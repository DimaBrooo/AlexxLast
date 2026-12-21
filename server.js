const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const session = require('express-session');
const dotenv = require('dotenv');
const sqlite3 = require('sqlite3');
const QRCode = require('qrcode');
const db = require('./database');

const rawDb = new sqlite3.Database(process.env.DB_PATH || path.join(__dirname, 'fitnessclubs.db'));

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
    secret: process.env.SESSION_SECRET || 'fitness-clubs-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));

const requireAuth = (req, res, next) => {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Требуется авторизация' });
    }
    next();
};

const requireAdmin = (req, res, next) => {
    if (req.session.role !== 'admin') {
        return res.status(403).json({ error: 'Доступно только администратору' });
    }
    next();
};

const requireStaff = (req, res, next) => {
    if (req.session.role === 'client') {
        return res.status(403).json({ error: 'Раздел доступен только сотрудникам клуба' });
    }
    next();
};

const clubScope = (req) => {
    if (req.session.role === 'manager') return req.session.clubId || -1;
    const id = req.query.club_id;
    return id ? Number(id) : null;
};

const canAccessClub = (req, clubId) => {
    if (req.session.role === 'admin') return true;
    return Number(req.session.clubId) === Number(clubId);
};

const canAccessClient = async (req, clientId) => {
    const client = await db.getClientById(clientId);
    if (!client) return { error: 'Клиент не найден', status: 404 };
    if (!canAccessClub(req, client.club_id)) return { error: 'Нет доступа к клиенту другого клуба', status: 403 };
    return { client };
};

// ========== АВТОРИЗАЦИЯ ==========

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body || {};
    try {
        if (!username || !password) {
            return res.status(400).json({ error: 'Введите логин и пароль' });
        }
        const user = await db.authenticateUser(username, password);
        if (user) {
            req.session.userId = user.id;
            req.session.username = user.username;
            req.session.role = user.role;
            req.session.clubId = user.club_id;
            req.session.clientId = user.client_id || null;

            res.json({
                message: 'Вход выполнен успешно',
                user: {
                    id: user.id,
                    username: user.username,
                    role: user.role,
                    club_id: user.club_id,
                    client_id: user.client_id || null
                }
            });
        } else {
            res.status(401).json({ error: 'Неверное имя пользователя или пароль' });
        }
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ message: 'Выход выполнен успешно' });
});

app.get('/api/current-user', (req, res) => {
    if (req.session.userId) {
        res.json({
            id: req.session.userId,
            username: req.session.username,
            role: req.session.role,
            club_id: req.session.clubId,
            client_id: req.session.clientId || null
        });
    } else {
        res.status(401).json({ error: 'Не авторизован' });
    }
});

// ========== КЛУБЫ ==========

app.get('/api/clubs', requireAuth, requireStaff, async (req, res) => {
    try {
        const clubs = await db.getAllClubs();
        if (req.session.role === 'manager') {
            return res.json(clubs.filter(c => c.id === req.session.clubId));
        }
        res.json(clubs);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/public/clubs', async (req, res) => {
    try {
        const clubs = await db.getAllClubs();
        res.json(clubs.map(c => ({ id: c.id, name: c.name, address: c.address, working_hours: c.working_hours })));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== ЛИЧНЫЙ КАБИНЕТ КЛИЕНТА ==========

app.post('/api/register', async (req, res) => {
    try {
        const result = await db.registerClientAccount(req.body || {});
        res.status(201).json({ message: 'Регистрация завершена, теперь войдите в систему', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/register-link', async (req, res) => {
    try {
        const result = await db.createClientAccountForExisting(req.body || {});
        res.status(201).json({ message: 'Учётная запись создана, теперь войдите в систему', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

const requireClientAccount = async (req, res) => {
    if (!req.session.userId) return null;
    const user = await db.getUserById(req.session.userId);
    if (!user || !user.client_id) return null;
    return user;
};

app.get('/api/me', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const data = await db.getClientPortalData(user.client_id);
        if (!data) return res.status(404).json({ error: 'Карточка клиента не найдена' });
        res.json({ account: { id: user.id, username: user.username, role: user.role }, ...data });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/me/renew', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });

        const { membership_type, payment_method, promo_code, bonus_spent } = req.body || {};
        const methodLabels = { card: 'карта', sbp: 'СБП', transfer: 'перевод', cash: 'наличные' };
        if (!['monthly', 'quarterly', 'yearly'].includes(membership_type)) {
            return res.status(400).json({ error: 'Выберите тип абонемента' });
        }
        if (!methodLabels[payment_method]) {
            return res.status(400).json({ error: 'Выберите способ оплаты' });
        }
        const bonusSpent = bonus_spent === undefined || bonus_spent === null || bonus_spent === ''
            ? 0
            : Number(bonus_spent);
        if (!Number.isInteger(bonusSpent) || bonusSpent < 0) {
            return res.status(400).json({ error: 'Количество бонусов должно быть целым неотрицательным числом' });
        }

        const client = await db.getClientById(user.client_id);
        if (!client) return res.status(404).json({ error: 'Карточка клиента не найдена' });
        if (client.status === 'frozen') {
            return res.status(400).json({ error: 'Абонемент заморожен: сначала разморозьте его в личном кабинете' });
        }

        // Цену не принимаем от клиента: сервер сам считает тариф, скидку и бонусы.
        const result = await db.renewMembership(user.client_id, {
            membership_type,
            payment_method,
            promo_code: promo_code ? String(promo_code).trim().toUpperCase() : null,
            bonus_spent: bonusSpent,
            created_by: user.id,
            description: `Онлайн-оплата абонемента (${methodLabels[payment_method]})`
        });
        res.json({ message: 'Оплата прошла, абонемент продлён', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/me/checkin', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const result = await db.addVisit({ client_id: user.client_id, created_by: user.id });
        res.status(201).json({
            message: result.bonus_earned > 0
                ? `Приход отмечен, начислено ${result.bonus_earned} бонусов. Хорошей тренировки!`
                : 'Приход отмечен, хорошей тренировки!',
            visitId: result.lastID,
            bonus_earned: result.bonus_earned,
            bonus_balance: result.bonus_balance
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/me/schedule', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        res.json(await db.getClubSchedule(user.club_id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/me/pass', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const code = await db.ensureClientPassCode(user.client_id);
        const payload = `FITNESS-PASS:${code}`;
        const qr = await QRCode.toDataURL(payload, {
            width: 320,
            margin: 2,
            errorCorrectionLevel: 'M',
            color: { dark: '#111827', light: '#ffffff' }
        });
        res.json({ code, payload, qr });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/me/notifications', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        res.json(await db.getClientNotifications(user.client_id, 30));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/me/notifications/read-all', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        await db.markAllNotificationsRead(user.client_id);
        res.json({ message: 'Все уведомления прочитаны' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/me/notifications/:id/read', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        await db.markNotificationRead(user.client_id, req.params.id);
        res.json({ message: 'Уведомление прочитано' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/me/promo/validate', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const { code, membership_type } = req.body || {};
        res.json(await db.validatePromo(user.client_id, code, membership_type));
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/me/classes', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const client = await db.getClientById(user.client_id);
        if (!client) return res.status(404).json({ error: 'Карточка клиента не найдена' });
        res.json(await db.getPortalClasses(user.client_id, client.club_id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/me/classes/:id/book', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const result = await db.bookGroupClass(user.client_id, req.params.id, req.body && req.body.booking_date);
        res.status(201).json({ message: 'Вы записаны на групповую тренировку', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/me/class-bookings/:id', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const result = await db.cancelGroupClassBooking(user.client_id, req.params.id);
        res.json({ message: 'Запись на тренировку отменена', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/me/freeze', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const until = req.body && req.body.until ? req.body.until : null;
        const result = await db.freezeClient(user.client_id, until, { selfService: true });
        res.json({ message: 'Абонемент заморожен', status: 'frozen', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/me/unfreeze', requireAuth, async (req, res) => {
    try {
        const user = await requireClientAccount(req);
        if (!user) return res.status(403).json({ error: 'Личный кабинет доступен только клиентам' });
        const result = await db.unfreezeClient(user.client_id);
        res.json({
            message: result.days_extended > 0
                ? `Абонемент разморожен, срок продлён на ${result.days_extended} дн.`
                : 'Абонемент разморожен',
            status: 'active',
            ...result
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

// Сотрудник отмечает визит по QR-коду или вручную введённому коду пропуска
app.post('/api/visits/pass', requireAuth, requireStaff, async (req, res) => {
    try {
        const client = await db.getClientByPassCode(req.body && req.body.code);
        if (!client) return res.status(404).json({ error: 'Пропуск не найден' });
        if (!canAccessClub(req, client.club_id)) {
            return res.status(403).json({ error: 'Клиент относится к другому клубу' });
        }
        const result = await db.addVisit({ client_id: client.id, created_by: req.session.userId });
        res.status(201).json({
            message: `Визит клиента ${client.full_name} отмечен`,
            visitId: result.lastID,
            bonus_earned: result.bonus_earned,
            bonus_balance: result.bonus_balance,
            client: {
                id: client.id,
                full_name: client.full_name,
                club_name: client.club_name,
                status: client.status,
                membership_end_date: client.membership_end_date
            }
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

// ========== ТРЕНЕРЫ И ЗАПИСИ ==========

app.get('/api/trainers', async (req, res) => {
    rawDb.all('SELECT * FROM trainers ORDER BY rating DESC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.get('/api/my-bookings', requireAuth, async (req, res) => {
    const user = await db.getUserById(req.session.userId);
    if (!user || !user.client_id) return res.json([]);
    rawDb.all(`
        SELECT b.*, t.name AS trainer_name, t.photo_url AS trainer_emoji
        FROM bookings b JOIN trainers t ON b.trainer_id = t.id
        WHERE b.client_id = ? AND b.status = 'active'
        ORDER BY b.booking_date DESC, b.start_time DESC
    `, [user.client_id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.get('/api/bookings', requireAuth, requireStaff, async (req, res) => {
    rawDb.all(`
        SELECT b.*, t.name AS trainer_name, c.full_name AS client_name
        FROM bookings b
        JOIN trainers t ON b.trainer_id = t.id
        JOIN clients c ON b.client_id = c.id
        WHERE b.status = 'active'
        ORDER BY b.booking_date DESC, b.start_time DESC LIMIT 200
    `, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/bookings', requireAuth, async (req, res) => {
    try {
        const { trainer_id, booking_date, start_time, end_time } = req.body || {};
        if (!trainer_id || !booking_date || !start_time) {
            return res.status(400).json({ error: 'Заполните дату и время' });
        }
        const user = await db.getUserById(req.session.userId);
        if (!user || !user.client_id) {
            return res.status(403).json({ error: 'Записаться могут только клиенты' });
        }
        const conflict = await new Promise((resolve) => {
            rawDb.get(`
                SELECT id FROM bookings
                WHERE trainer_id = ? AND booking_date = ? AND status = 'active'
                  AND NOT (end_time <= ? OR start_time >= ?)
            `, [trainer_id, booking_date, end_time || start_time, start_time], (e, r) => resolve(r));
        });
        if (conflict) return res.status(400).json({ error: 'Это время уже занято у тренера' });

        rawDb.run(`
            INSERT INTO bookings (trainer_id, client_id, booking_date, start_time, end_time)
            VALUES (?, ?, ?, ?, ?)
        `, [trainer_id, user.client_id, booking_date, start_time, end_time || null], function (err) {
            if (err) return res.status(400).json({ error: err.message });
            res.status(201).json({ message: 'Запись создана!', bookingId: this.lastID });
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/bookings/:id', requireAuth, requireStaff, async (req, res) => {
    rawDb.run(`DELETE FROM bookings WHERE id = ?`, [req.params.id], (err) => {
        if (err) return res.status(400).json({ error: err.message });
        res.json({ message: 'Запись удалена' });
    });
});

app.post('/api/trainers', requireAuth, requireAdmin, async (req, res) => {
    const { name, specialty, description, photo_url, rating } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Укажите имя тренера' });
    rawDb.run(`
        INSERT INTO trainers (name, specialty, description, photo_url, rating)
        VALUES (?, ?, ?, ?, ?)
    `, [name, specialty || '', description || '', photo_url || '🏋️', Number(rating) || 5.0], function (err) {
        if (err) return res.status(400).json({ error: err.message });
        res.status(201).json({ message: 'Тренер добавлен', trainerId: this.lastID });
    });
});

// ========== КЛУБЫ (детали) ==========

app.get('/api/clubs/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        if (!canAccessClub(req, req.params.id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const club = await db.getClubById(req.params.id);
        if (club) res.json(club);
        else res.status(404).json({ error: 'Клуб не найден' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/clubs', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        const result = await db.createClub(req.body || {});
        res.status(201).json({ message: 'Клуб создан', clubId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/clubs/:id', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        await db.updateClub(req.params.id, req.body || {});
        res.json({ message: 'Клуб обновлён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/clubs/:id', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        await db.deleteClub(req.params.id);
        res.json({ message: 'Клуб закрыт' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/clubs/:id/schedule', requireAuth, async (req, res) => {
    try {
        if (req.session.role === 'client') {
            const user = await db.getUserById(req.session.userId);
            if (!user || Number(user.club_id) !== Number(req.params.id)) {
                return res.status(403).json({ error: 'Нет доступа к этому клубу' });
            }
        } else if (!canAccessClub(req, req.params.id)) {
            return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        }
        const schedule = await db.getClubSchedule(req.params.id);
        res.json(schedule);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== РАСПИСАНИЕ ==========

app.post('/api/schedule', requireAuth, requireStaff, async (req, res) => {
    try {
        const data = req.body || {};
        if (!canAccessClub(req, data.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const result = await db.createClass(data);
        res.status(201).json({ message: 'Занятие добавлено', classId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/schedule/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        const cls = await db.getClassById(req.params.id);
        if (!cls) return res.status(404).json({ error: 'Занятие не найдено' });
        if (!canAccessClub(req, cls.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const data = req.body || {};
        const merged = { ...cls, ...data };
        if (merged.end_time <= merged.start_time) {
            return res.status(400).json({ error: 'Время окончания должно быть позже начала' });
        }
        await db.updateClass(req.params.id, data);
        res.json({ message: 'Занятие обновлено' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/schedule/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        const cls = await db.getClassById(req.params.id);
        if (!cls) return res.status(404).json({ error: 'Занятие не найдено' });
        if (!canAccessClub(req, cls.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        await db.deleteClass(req.params.id);
        res.json({ message: 'Занятие удалено' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== КЛИЕНТЫ ==========

app.get('/api/clients', requireAuth, requireStaff, async (req, res) => {
    try {
        const clients = await db.getAllClients(clubScope(req));
        res.json(clients);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(access.client);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/clients', requireAuth, requireStaff, async (req, res) => {
    try {
        const body = req.body || {};
        if (!canAccessClub(req, body.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const result = await db.createClient({ ...body, created_by: req.session.userId });
        res.status(201).json({
            message: 'Клиент создан',
            clientId: result.lastID,
            membership_end: result.membership_end
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/clients/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const body = req.body || {};
        if (body.club_id !== undefined && !canAccessClub(req, body.club_id)) {
            return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        }
        if (req.session.role === 'manager') delete body.club_id;
        await db.updateClient(req.params.id, body);
        res.json({ message: 'Клиент обновлён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/freeze', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const until = req.body && req.body.until ? req.body.until : null;
        const result = await db.freezeClient(req.params.id, until);
        res.json({ message: 'Абонемент заморожен', status: 'frozen', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/unfreeze', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.unfreezeClient(req.params.id);
        const msg = result.days_extended > 0
            ? `Абонемент разморожен, срок продлён на ${result.days_extended} дн.`
            : 'Абонемент разморожен';
        res.json({ message: msg, status: 'active', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/renew', requireAuth, async (req, res) => {
    try {
        const isSelf = req.session.role === 'client' && String(req.session.clientId) === String(req.params.id);
        if (!isSelf) {
            const access = await canAccessClient(req, req.params.id);
            if (access.error) return res.status(access.status).json({ error: access.error });
        }
        const result = await db.renewMembership(req.params.id, { ...(req.body || {}), created_by: req.session.userId });
        res.json({ message: 'Абонемент продлён', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/clients/:id', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        await db.deleteClient(req.params.id);
        res.json({ message: 'Клиент удалён' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id/memberships', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientMemberships(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== СТАТИСТИКА, ДАШБОРД, ПОИСК ==========

app.get('/api/statistics', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.getStatistics(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/dashboard', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.getDashboard(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/search/:query', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.searchClients(req.params.query, clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/reminders', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.getExpiringMemberships(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== ПЛАТЕЖИ И ПОСЕЩЕНИЯ ==========

app.get('/api/payments', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.getAllPayments({ clubId: clubScope(req), limit: req.query.limit }));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id/payments', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientPayments(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/payments', requireAuth, requireStaff, async (req, res) => {
    try {
        const body = req.body || {};
        const access = await canAccessClient(req, body.client_id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.addPayment({ ...body, created_by: req.session.userId });
        res.status(201).json({ message: 'Платёж добавлен', paymentId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/visits', requireAuth, requireStaff, async (req, res) => {
    try {
        res.json(await db.getAllVisits({ clubId: clubScope(req), limit: req.query.limit }));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/visits', requireAuth, requireStaff, async (req, res) => {
    try {
        const body = req.body || {};
        const access = await canAccessClient(req, body.client_id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.addVisit({ ...body, created_by: req.session.userId });
        res.status(201).json({
            message: 'Посещение зарегистрировано',
            visitId: result.lastID,
            bonus_earned: result.bonus_earned,
            bonus_balance: result.bonus_balance
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/clients/:id/visits', requireAuth, requireStaff, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientVisits(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== СОТРУДНИКИ (только админ) ==========

app.get('/api/users', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        res.json(await db.getAllUsers());
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/users', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        const { username, password, role, club_id } = req.body || {};
        const result = await db.createUser(username, password, role, club_id);
        res.status(201).json({ message: 'Сотрудник создан', userId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/users/:id', requireAuth, requireStaff, requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (id === req.session.userId) return res.status(400).json({ error: 'Нельзя удалить самого себя' });
        const user = await db.getUserById(id);
        if (!user) return res.status(404).json({ error: 'Пользователь не найден' });
        if (user.role === 'admin' && (await db.countAdmins()) <= 1) {
            return res.status(400).json({ error: 'Нельзя удалить последнего администратора' });
        }
        await db.deleteUser(id);
        res.json({ message: 'Сотрудник удалён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

// ========== ЭКСПОРТ CSV ==========

const csvCell = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[";\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
};

const sendCsv = (res, filename, headers, rows) => {
    const lines = [headers.map(csvCell).join(';')]
        .concat(rows.map(r => r.map(csvCell).join(';')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send('\ufeff' + lines.join('\r\n'));
};

const MEMBERSHIP_LABELS = { monthly: 'Месячный', quarterly: 'Квартальный', yearly: 'Годовой' };
const STATUS_LABELS = { active: 'Активен', frozen: 'Заморожен', expired: 'Истёк', inactive: 'Неактивен' };
const PAYMENT_LABELS = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод' };

app.get('/api/export/clients.csv', requireAuth, requireStaff, async (req, res) => {
    try {
        const clients = await db.getAllClients(clubScope(req));
        sendCsv(res, 'clients.csv',
            ['ID', 'ФИО', 'Клуб', 'Телефон', 'Email', 'Дата рождения', 'Абонемент', 'Начало', 'Окончание', 'Стоимость', 'Статус', 'Посещений', 'Оплачено'],
            clients.map(c => [
                c.id, c.full_name, c.club_name, c.phone, c.email, c.birth_date,
                MEMBERSHIP_LABELS[c.membership_type] || c.membership_type,
                c.start_date, c.membership_end_date, c.price,
                STATUS_LABELS[c.status] || c.status, c.visits_count, c.total_paid
            ]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/export/payments.csv', requireAuth, requireStaff, async (req, res) => {
    try {
        const payments = await db.getAllPayments({ clubId: clubScope(req), limit: 100000 });
        sendCsv(res, 'payments.csv',
            ['ID', 'Дата', 'Клиент', 'Клуб', 'Сумма', 'Способ оплаты', 'Описание'],
            payments.map(p => [
                p.id, p.payment_date, p.full_name, p.club_name, p.amount,
                PAYMENT_LABELS[p.payment_method] || p.payment_method, p.description
            ]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/export/visits.csv', requireAuth, requireStaff, async (req, res) => {
    try {
        const visits = await db.getAllVisits({ clubId: clubScope(req), limit: 100000 });
        sendCsv(res, 'visits.csv',
            ['ID', 'Дата', 'Время', 'Клиент', 'Клуб'],
            visits.map(v => [v.id, v.visit_date, v.check_in_time, v.full_name, v.club_name]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Главная страница
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Сервер запущен на порту ${PORT}`);
        console.log(`Откройте http://localhost:${PORT} в браузере`);
        console.log(`Логин: admin / admin123`);
    });
}

module.exports = app;