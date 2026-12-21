const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const dbPath = process.env.DB_PATH || path.join(__dirname, 'fitnessclubs.db');
const db = new sqlite3.Database(dbPath);

const MEMBERSHIP_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const MEMBERSHIP_PRICES = { monthly: 5000, quarterly: 13500, yearly: 48000 };

// Эффективный статус клиента: active + истёкший абонемент => expired
const CLIENT_STATUS_SQL = `
    CASE
        WHEN c.status = 'active'
            AND (SELECT MAX(m.end_date) FROM memberships m WHERE m.client_id = c.id) IS NOT NULL
            AND (SELECT MAX(m.end_date) FROM memberships m WHERE m.client_id = c.id) < DATE('now', 'localtime')
        THEN 'expired'
        ELSE c.status
    END`;

function toDateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayStr() {
    return toDateStr(new Date());
}

function nowTimeStr() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function addDays(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return toDateStr(new Date(y, m - 1, d + days));
}

function addMonths(dateStr, months) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const target = new Date(y, m - 1 + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d, lastDay));
    return toDateStr(target);
}

const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this);
    });
});

const get = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
    });
});

const all = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
    });
});

db.serialize(() => {
    db.run(`
        CREATE TABLE IF NOT EXISTS clubs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            address TEXT,
            phone TEXT,
            email TEXT,
            description TEXT,
            working_hours TEXT DEFAULT 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00',
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`ALTER TABLE clubs ADD COLUMN working_hours TEXT DEFAULT 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00'`, () => {});

    db.run(`
        CREATE TABLE IF NOT EXISTS group_classes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            trainer TEXT,
            day_of_week INTEGER NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            room TEXT,
            capacity INTEGER DEFAULT 20,
            FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            role TEXT DEFAULT 'user',
            club_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (club_id) REFERENCES clubs(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            full_name TEXT NOT NULL,
            phone TEXT NOT NULL,
            birth_date DATE,
            email TEXT,
            address TEXT,
            membership_type TEXT DEFAULT 'monthly',
            start_date DATE DEFAULT CURRENT_DATE,
            price REAL DEFAULT 0,
            status TEXT DEFAULT 'active',
            notes TEXT,
            created_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            payment_date DATE DEFAULT CURRENT_DATE,
            payment_method TEXT DEFAULT 'cash',
            description TEXT,
            created_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS memberships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            start_date DATE NOT NULL,
            end_date DATE NOT NULL,
            price REAL NOT NULL,
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS visits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            visit_date DATE DEFAULT CURRENT_DATE,
            check_in_time TIME DEFAULT CURRENT_TIME,
            created_by INTEGER,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    // Миграции для уже существующих баз
    db.run(`ALTER TABLE clients ADD COLUMN frozen_at DATE`, () => {});
    db.run(`ALTER TABLE clients ADD COLUMN freeze_until DATE`, () => {});
    // Привязка учётной записи клиента (role='client') к карточке клиента
    db.run(`ALTER TABLE users ADD COLUMN client_id INTEGER`, () => {});

    // Тренеры и брони нужны серверу сразу, а не только после add_trainers.js:
    // без этих таблиц на чистой базе падают /api/trainers и /api/my-bookings.
    // Самих демо-тренеров здесь не создаём, этим занимается add_trainers.js.
    db.run(`
        CREATE TABLE IF NOT EXISTS trainers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            specialty TEXT,
            description TEXT,
            photo_url TEXT,
            rating REAL DEFAULT 5.0
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS bookings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            trainer_id INTEGER NOT NULL,
            client_id INTEGER NOT NULL,
            booking_date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT,
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (trainer_id) REFERENCES trainers(id),
            FOREIGN KEY (client_id) REFERENCES clients(id)
        )
    `);

    db.run(`CREATE INDEX IF NOT EXISTS idx_bookings_client ON bookings(client_id, booking_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_bookings_trainer ON bookings(trainer_id, booking_date)`);

    // ===== ЛИЧНЫЙ КАБИНЕТ: пропуск, бонусы, промокоды, уведомления =====
    db.run(`ALTER TABLE clients ADD COLUMN pass_code TEXT`, () => {});
    db.run(`ALTER TABLE clients ADD COLUMN bonus_balance INTEGER DEFAULT 0`, () => {});
    db.run(`ALTER TABLE clients ADD COLUMN freeze_used_days INTEGER DEFAULT 0`, () => {});
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_pass_code ON clients(pass_code) WHERE pass_code IS NOT NULL`);

    db.run(`ALTER TABLE payments ADD COLUMN base_amount REAL`, () => {});
    db.run(`ALTER TABLE payments ADD COLUMN discount_amount REAL DEFAULT 0`, () => {});
    db.run(`ALTER TABLE payments ADD COLUMN promo_code TEXT`, () => {});
    db.run(`ALTER TABLE payments ADD COLUMN bonus_spent INTEGER DEFAULT 0`, () => {});
    db.run(`ALTER TABLE payments ADD COLUMN bonus_earned INTEGER DEFAULT 0`, () => {});

    db.run(`ALTER TABLE memberships ADD COLUMN base_price REAL`, () => {});
    db.run(`ALTER TABLE memberships ADD COLUMN discount_amount REAL DEFAULT 0`, () => {});
    db.run(`ALTER TABLE memberships ADD COLUMN promo_code TEXT`, () => {});
    db.run(`ALTER TABLE memberships ADD COLUMN bonus_spent INTEGER DEFAULT 0`, () => {});
    db.run(`ALTER TABLE memberships ADD COLUMN bonus_earned INTEGER DEFAULT 0`, () => {});

    db.run(`
        CREATE TABLE IF NOT EXISTS client_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            type TEXT NOT NULL DEFAULT 'info',
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            dedupe_key TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        )
    `);
    db.run(`CREATE INDEX IF NOT EXISTS idx_notifications_client ON client_notifications(client_id, is_read, created_at)`);
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON client_notifications(dedupe_key) WHERE dedupe_key IS NOT NULL`);

    db.run(`
        CREATE TABLE IF NOT EXISTS bonus_transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            points INTEGER NOT NULL,
            reason TEXT NOT NULL,
            payment_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE SET NULL
        )
    `);
    db.run(`CREATE INDEX IF NOT EXISTS idx_bonus_client ON bonus_transactions(client_id, created_at)`);

    db.run(`
        CREATE TABLE IF NOT EXISTS promo_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            discount_percent INTEGER NOT NULL,
            description TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            max_uses INTEGER,
            used_count INTEGER NOT NULL DEFAULT 0,
            valid_until DATE,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS promo_redemptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            promo_id INTEGER NOT NULL,
            client_id INTEGER NOT NULL,
            payment_id INTEGER,
            discount_amount REAL NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(promo_id, client_id),
            FOREIGN KEY (promo_id) REFERENCES promo_codes(id) ON DELETE CASCADE,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE SET NULL
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS class_bookings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            class_id INTEGER NOT NULL,
            client_id INTEGER NOT NULL,
            booking_date DATE NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            cancelled_at DATETIME,
            FOREIGN KEY (class_id) REFERENCES group_classes(id) ON DELETE CASCADE,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        )
    `);
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_class_bookings_unique ON class_bookings(class_id, client_id, booking_date) WHERE status = 'active'`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_class_bookings_date ON class_bookings(booking_date, class_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_class_bookings_client ON class_bookings(client_id, booking_date)`);

    // Демо-промокоды для защиты курсовой
    db.run(`
        INSERT OR IGNORE INTO promo_codes (code, discount_percent, description, valid_until)
        VALUES
            ('FIT2026', 10, 'Скидка 10% на продление абонемента', '2027-12-31'),
            ('WELCOME5', 5, 'Скидка 5% для новых клиентов', '2027-12-31'),
            ('STUDENT15', 15, 'Студенческая скидка 15%', '2027-12-31')
    `);

    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_club ON clients(club_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(status)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_payments_client ON payments(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_memberships_client ON memberships(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_visits_client ON visits(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_visits_date ON visits(visit_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_classes_club ON group_classes(club_id)`);

    const salt = bcrypt.genSaltSync(10);
    const adminPassword = bcrypt.hashSync('admin123', salt);

    db.get(`SELECT * FROM users WHERE username = 'admin'`, (err, row) => {
        if (!row) {
            db.run(`INSERT INTO users (username, password, role) VALUES (?, ?, ?)`,
                ['admin', adminPassword, 'admin']);
            console.log('Администратор: admin / admin123');
        }
    });

    // Клубы + расписание
    db.get(`SELECT COUNT(*) as cnt FROM clubs`, (err, row) => {
        if (!err && row && row.cnt === 0) {
            const clubs = [
                ['FitLife Центр', 'ул. Ленина, 15', '+7 (495) 111-22-33', 'info@fitlife-center.ru',
                    'Современный фитнес-клуб в центре города. Тренажёрный зал, групповые программы, сауна.',
                    'Пн–Пт 07:00–23:00, Сб–Вс 09:00–22:00'],
                ['PowerGym Север', 'пр. Победы, 42', '+7 (495) 222-33-44', 'north@powergym.ru',
                    'Силовые тренировки, кроссфит-зона, персональные тренеры.',
                    'Пн–Пт 06:30–23:00, Сб–Вс 08:00–21:00'],
                ['YogaSpace Юг', 'ул. Солнечная, 8', '+7 (495) 333-44-55', 'hello@yogaspace.ru',
                    'Йога, пилатес, растяжка, медитация. Спокойная атмосфера.',
                    'Пн–Вс 08:00–22:00'],
                ['CrossFit Arena', 'ул. Спортивная, 3', '+7 (495) 444-55-66', 'arena@crossfit.ru',
                    'Функциональный тренинг, соревнования, открытые площадки.',
                    'Пн–Пт 07:00–22:00, Сб–Вс 09:00–20:00']
            ];

            let inserted = 0;
            clubs.forEach((c, idx) => {
                db.run(
                    `INSERT INTO clubs (name, address, phone, email, description, working_hours) VALUES (?, ?, ?, ?, ?, ?)`,
                    c,
                    function () {
                        const clubId = this.lastID;
                        seedSchedule(clubId, idx);
                        inserted++;
                        if (inserted === clubs.length) {
                            console.log('Созданы 4 клуба с расписанием групповых тренировок');
                            ensureManager();
                        }
                    }
                );
            });
        } else if (!err && row && row.cnt > 0) {
            ensureManager();
            // Если клубы уже есть, но расписания нет — заполним
            db.get(`SELECT COUNT(*) as cnt FROM group_classes`, (e2, r2) => {
                if (!e2 && r2 && r2.cnt === 0) {
                    db.all(`SELECT id FROM clubs ORDER BY id`, [], (e3, rows) => {
                        if (rows) {
                            rows.forEach((cl, idx) => seedSchedule(cl.id, idx % 4));
                            console.log('Добавлено расписание для существующих клубов');
                        }
                    });
                }
            });
        }
    });
});

function ensureManager() {
    db.get(`SELECT COUNT(*) as cnt FROM users WHERE role = 'manager'`, (err, row) => {
        if (err || !row || row.cnt > 0) return;
        db.get(`SELECT id FROM clubs WHERE status = 'active' ORDER BY id LIMIT 1 OFFSET 1`, (e2, club) => {
            if (e2 || !club) return;
            const hash = bcrypt.hashSync('manager123', bcrypt.genSaltSync(10));
            db.run(`INSERT INTO users (username, password, role, club_id) VALUES (?, ?, ?, ?)`,
                ['manager', hash, 'manager', club.id], () => {
                    console.log('Менеджер клуба: manager / manager123');
                });
        });
    });
}

function seedSchedule(clubId, variant) {
    // day_of_week: 1=Пн … 7=Вс
    const schedules = [
        // FitLife
        [
            ['Силовая', 'Алексей К.', 1, '09:00', '10:00', 'Зал 1'],
            ['Йога', 'Мария С.', 1, '18:00', '19:00', 'Студия A'],
            ['HIIT', 'Дмитрий Р.', 2, '08:00', '08:45', 'Зал 2'],
            ['Пилатес', 'Анна В.', 2, '19:00', '20:00', 'Студия A'],
            ['Кроссфит', 'Игорь М.', 3, '10:00', '11:00', 'Зал 2'],
            ['Зумба', 'Елена Т.', 3, '18:30', '19:30', 'Зал 1'],
            ['Силовая', 'Алексей К.', 4, '09:00', '10:00', 'Зал 1'],
            ['Стретчинг', 'Мария С.', 4, '19:00', '20:00', 'Студия A'],
            ['HIIT', 'Дмитрий Р.', 5, '08:00', '08:45', 'Зал 2'],
            ['Йога', 'Мария С.', 5, '18:00', '19:00', 'Студия A'],
            ['Функциональный тренинг', 'Игорь М.', 6, '11:00', '12:00', 'Зал 2'],
            ['Пилатес', 'Анна В.', 6, '16:00', '17:00', 'Студия A'],
            ['Йога для начинающих', 'Мария С.', 7, '10:00', '11:00', 'Студия A']
        ],
        // PowerGym
        [
            ['Силовой цикл', 'Сергей П.', 1, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 1, '19:00', '20:00', 'Бокс'],
            ['Грудь и трицепс', 'Сергей П.', 2, '10:00', '11:00', 'Тренажёрный'],
            ['HIIT', 'Олег Н.', 2, '18:00', '18:45', 'Бокс'],
            ['Спина и бицепс', 'Сергей П.', 3, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 3, '19:00', '20:00', 'Бокс'],
            ['Ноги', 'Сергей П.', 4, '10:00', '11:00', 'Тренажёрный'],
            ['Функциональный', 'Олег Н.', 4, '18:00', '19:00', 'Бокс'],
            ['Full body', 'Сергей П.', 5, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 5, '19:00', '20:00', 'Бокс'],
            ['Силовой', 'Сергей П.', 6, '11:00', '12:00', 'Тренажёрный'],
            ['Open gym', 'Олег Н.', 7, '10:00', '12:00', 'Бокс']
        ],
        // YogaSpace
        [
            ['Хатха-йога', 'Ольга К.', 1, '09:00', '10:15', 'Зал света'],
            ['Виньяса', 'Ирина Л.', 1, '18:00', '19:15', 'Зал света'],
            ['Пилатес', 'Ольга К.', 2, '10:00', '11:00', 'Зал тишины'],
            ['Инь-йога', 'Ирина Л.', 2, '19:00', '20:15', 'Зал света'],
            ['Хатха-йога', 'Ольга К.', 3, '09:00', '10:15', 'Зал света'],
            ['Стретчинг', 'Ирина Л.', 3, '18:00', '19:00', 'Зал тишины'],
            ['Виньяса', 'Ольга К.', 4, '10:00', '11:15', 'Зал света'],
            ['Медитация', 'Ирина Л.', 4, '19:30', '20:15', 'Зал тишины'],
            ['Пилатес', 'Ольга К.', 5, '09:00', '10:00', 'Зал тишины'],
            ['Хатха-йога', 'Ирина Л.', 5, '18:00', '19:15', 'Зал света'],
            ['Виньяса flow', 'Ольга К.', 6, '11:00', '12:15', 'Зал света'],
            ['Инь-йога', 'Ирина Л.', 6, '16:00', '17:15', 'Зал тишины'],
            ['Мягкая практика', 'Ольга К.', 7, '10:00', '11:15', 'Зал света']
        ],
        // CrossFit Arena
        [
            ['WOD', 'Максим Б.', 1, '07:30', '08:30', 'Арена'],
            ['Gymnastics', 'Катя С.', 1, '18:00', '19:00', 'Арена'],
            ['Strength', 'Максим Б.', 2, '08:00', '09:00', 'Арена'],
            ['WOD', 'Катя С.', 2, '19:00', '20:00', 'Арена'],
            ['Endurance', 'Максим Б.', 3, '07:30', '08:30', 'Арена'],
            ['WOD', 'Катя С.', 3, '18:00', '19:00', 'Арена'],
            ['Strength', 'Максим Б.', 4, '08:00', '09:00', 'Арена'],
            ['WOD', 'Катя С.', 4, '19:00', '20:00', 'Арена'],
            ['WOD', 'Максим Б.', 5, '07:30', '08:30', 'Арена'],
            ['Open gym', 'Катя С.', 5, '18:00', '20:00', 'Арена'],
            ['Team WOD', 'Максим Б.', 6, '11:00', '12:00', 'Арена'],
            ['Mobility', 'Катя С.', 6, '16:00', '17:00', 'Арена'],
            ['Open gym', 'Максим Б.', 7, '10:00', '13:00', 'Арена']
        ]
    ];

    const list = schedules[variant] || schedules[0];
    list.forEach(item => {
        db.run(
            `INSERT INTO group_classes (club_id, title, trainer, day_of_week, start_time, end_time, room)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [clubId, item[0], item[1], item[2], item[3], item[4], item[5]]
        );
    });
}

function generatePassCode() {
    const raw = crypto.randomBytes(6).toString('hex').toUpperCase();
    return `FIT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

async function ensureClientPassCode(clientId) {
    const row = await get(`SELECT pass_code FROM clients WHERE id = ?`, [clientId]);
    if (!row) return null;
    if (row.pass_code) return row.pass_code;

    for (let attempt = 0; attempt < 10; attempt++) {
        const code = generatePassCode();
        try {
            const result = await run(
                `UPDATE clients SET pass_code = ? WHERE id = ? AND (pass_code IS NULL OR pass_code = '')`,
                [code, clientId]
            );
            if (result.changes) return code;
            const current = await get(`SELECT pass_code FROM clients WHERE id = ?`, [clientId]);
            if (current && current.pass_code) return current.pass_code;
        } catch (err) {
            if (!String(err.message || '').includes('UNIQUE')) throw err;
        }
    }
    throw new Error('Не удалось создать код пропуска');
}

async function createClientNotification(clientId, type, title, message, dedupeKey = null) {
    if (!clientId) return null;
    return run(`
        INSERT OR IGNORE INTO client_notifications (client_id, type, title, message, dedupe_key)
        VALUES (?, ?, ?, ?, ?)
    `, [clientId, type || 'info', title, message, dedupeKey]);
}

async function addBonusTransaction(clientId, points, reason, paymentId = null) {
    const value = Math.trunc(Number(points) || 0);
    const row = await get(`SELECT COALESCE(bonus_balance, 0) AS balance FROM clients WHERE id = ?`, [clientId]);
    if (!row) throw new Error('Клиент не найден');
    const balance = Number(row.balance) || 0;
    if (!value) return balance;
    if (value < 0 && balance < Math.abs(value)) throw new Error('Недостаточно бонусов');

    await run(`
        INSERT INTO bonus_transactions (client_id, points, reason, payment_id)
        VALUES (?, ?, ?, ?)
    `, [clientId, value, reason, paymentId]);
    const nextBalance = balance + value;
    await run(`UPDATE clients SET bonus_balance = ? WHERE id = ?`, [nextBalance, clientId]);
    return nextBalance;
}

function daysBetweenDates(from, to) {
    return Math.round((new Date(to) - new Date(from)) / 86400000);
}

async function validatePromoForClient(clientId, code, baseAmount) {
    const normalized = String(code || '').trim().toUpperCase();
    if (!normalized) return null;
    const promo = await get(`SELECT * FROM promo_codes WHERE code = ?`, [normalized]);
    if (!promo || !promo.is_active) throw new Error('Промокод не найден или уже не действует');
    if (promo.valid_until && promo.valid_until < todayStr()) throw new Error('Срок действия промокода истёк');
    if (promo.max_uses && Number(promo.used_count) >= Number(promo.max_uses)) {
        throw new Error('Лимит использований промокода исчерпан');
    }
    const used = await get(
        `SELECT id FROM promo_redemptions WHERE promo_id = ? AND client_id = ?`,
        [promo.id, clientId]
    );
    if (used) throw new Error('Вы уже использовали этот промокод');
    return {
        ...promo,
        code: normalized,
        discount_amount: Math.round((Number(baseAmount) || 0) * Number(promo.discount_percent) / 100)
    };
}

const CLIENT_COLUMNS = `
    c.id, c.club_id, c.full_name, c.phone, c.birth_date, c.email, c.address,
    c.membership_type, c.start_date, c.price, c.notes, c.created_by,
    c.created_at, c.updated_at, c.frozen_at, c.freeze_until,
    COALESCE(c.bonus_balance, 0) AS bonus_balance,
    COALESCE(c.freeze_used_days, 0) AS freeze_used_days,
    ${CLIENT_STATUS_SQL} AS status,
    cl.name AS club_name, u.username AS created_by_name,
    (SELECT id FROM users WHERE client_id = c.id AND role = 'client' LIMIT 1) AS user_id,
    (SELECT COUNT(*) FROM payments WHERE client_id = c.id) AS payments_count,
    (SELECT COUNT(*) FROM visits WHERE client_id = c.id) AS visits_count,
    (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE client_id = c.id) AS total_paid,
    (SELECT MAX(end_date) FROM memberships WHERE client_id = c.id) AS membership_end_date
`;

const database = {
    // ===== КЛУБЫ =====
    getAllClubs: () => all(`
        SELECT c.*,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id) AS clients_count,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id AND status = 'active') AS active_clients
        FROM clubs c
        WHERE c.status = 'active'
        ORDER BY c.name
    `),

    getClubById: (id) => get(`
        SELECT c.*,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id) AS clients_count,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id AND status = 'active') AS active_clients
        FROM clubs c WHERE c.id = ?
    `, [id]),

    createClub: async (d) => {
        const name = (d.name || '').trim();
        if (!name) throw new Error('Укажите название клуба');
        return run(
            `INSERT INTO clubs (name, address, phone, email, description, working_hours) VALUES (?, ?, ?, ?, ?, ?)`,
            [name, d.address || null, d.phone || null, d.email || null, d.description || null,
                d.working_hours || 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00']
        );
    },

    updateClub: async (id, d) => {
        const allowed = ['name', 'address', 'phone', 'email', 'description', 'working_hours', 'status'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (d[f] !== undefined) {
                if (f === 'name' && !String(d[f]).trim()) throw new Error('Укажите название клуба');
                sets.push(`${f} = ?`);
                params.push(d[f]);
            }
        }
        if (!sets.length) return { changes: 0 };
        params.push(id);
        return run(`UPDATE clubs SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClub: async (id) => {
        const row = await get(`SELECT COUNT(*) AS cnt FROM clients WHERE club_id = ? AND status != 'inactive'`, [id]);
        if (row && row.cnt > 0) {
            throw new Error('В клубе есть клиенты — сначала переведите или удалите их');
        }
        return run(`UPDATE clubs SET status = 'inactive' WHERE id = ?`, [id]);
    },

    // ===== РАСПИСАНИЕ =====
    getClubSchedule: (clubId) => all(`
        SELECT * FROM group_classes
        WHERE club_id = ?
        ORDER BY day_of_week, start_time
    `, [clubId]),

    getClassById: (id) => get(`SELECT * FROM group_classes WHERE id = ?`, [id]),

    createClass: async (d) => {
        const title = (d.title || '').trim();
        if (!d.club_id) throw new Error('Не указан клуб');
        if (!title) throw new Error('Укажите название занятия');
        const day = Number(d.day_of_week);
        if (!(day >= 1 && day <= 7)) throw new Error('Некорректный день недели');
        const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
        if (!timeRe.test(d.start_time || '') || !timeRe.test(d.end_time || '')) {
            throw new Error('Укажите время в формате ЧЧ:ММ');
        }
        if (d.end_time <= d.start_time) throw new Error('Время окончания должно быть позже начала');
        return run(
            `INSERT INTO group_classes (club_id, title, trainer, day_of_week, start_time, end_time, room, capacity)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [d.club_id, title, d.trainer || null, day, d.start_time, d.end_time, d.room || null, Number(d.capacity) || 20]
        );
    },

    updateClass: async (id, d) => {
        const allowed = ['title', 'trainer', 'day_of_week', 'start_time', 'end_time', 'room', 'capacity'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (d[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(d[f]);
            }
        }
        if (!sets.length) return { changes: 0 };
        params.push(id);
        return run(`UPDATE group_classes SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClass: (id) => run(`DELETE FROM group_classes WHERE id = ?`, [id]),

    // ===== ПОЛЬЗОВАТЕЛИ =====
    getAllUsers: () => all(`
        SELECT u.id, u.username, u.role, u.club_id, u.client_id, u.created_at,
               cl.name AS club_name, c.full_name AS client_name
        FROM users u
        LEFT JOIN clubs cl ON u.club_id = cl.id
        LEFT JOIN clients c ON u.client_id = c.id
        ORDER BY u.id
    `),

    getUserById: (id) => get(`SELECT * FROM users WHERE id = ?`, [id]),

    countAdmins: async () => {
        const row = await get(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'`);
        return row ? row.cnt : 0;
    },

    createUser: async (username, password, role, clubId = null) => {
        const login = (username || '').trim();
        if (!login) throw new Error('Укажите логин');
        if (!password || String(password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        const r = role === 'admin' ? 'admin' : 'manager';
        if (r === 'manager' && !clubId) throw new Error('Для менеджера выберите клуб');
        const existing = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (existing) throw new Error('Пользователь с таким логином уже существует');
        const hash = bcrypt.hashSync(password, bcrypt.genSaltSync(10));
        return run(
            'INSERT INTO users (username, password, role, club_id) VALUES (?, ?, ?, ?)',
            [login, hash, r, r === 'manager' ? clubId : null]
        );
    },

    deleteUser: (id) => run(`DELETE FROM users WHERE id = ?`, [id]),

    // ===== ЛИЧНЫЙ КАБИНЕТ КЛИЕНТА =====

    // Регистрация клиента: создаёт карточку клиента + учётную запись role='client'
    registerClientAccount: async (d) => {
        const login = (d.username || '').trim();
        const fullName = (d.full_name || '').trim();
        const cleanPhone = (d.phone || '').trim();

        if (!login) throw new Error('Укажите логин');
        if (login.length < 3) throw new Error('Логин должен быть не короче 3 символов');
        if (!/^[A-Za-zА-Яа-яЁё0-9_.@-]+$/.test(login)) throw new Error('Логин может содержать только буквы, цифры и _ . @ -');
        if (!d.password || String(d.password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        if (d.password !== d.confirm_password) throw new Error('Пароли не совпадают');
        if (!fullName) throw new Error('Укажите ФИО');
        if (!cleanPhone) throw new Error('Укажите телефон');
        if (!d.club_id) throw new Error('Выберите клуб');

        const club = await get(`SELECT id, name FROM clubs WHERE id = ? AND status = 'active'`, [d.club_id]);
        if (!club) throw new Error('Клуб не найден');

        const dupLogin = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (dupLogin) throw new Error('Пользователь с таким логином уже существует');

        const type = MEMBERSHIP_MONTHS[d.membership_type] ? d.membership_type : 'monthly';
        const start = todayStr();
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);
        const amount = Number(d.price) > 0 ? Number(d.price) : MEMBERSHIP_PRICES[type];

        const cRes = await run(`
            INSERT INTO clients (
                club_id, full_name, phone, birth_date, email, address,
                membership_type, start_date, price, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            d.club_id, fullName, cleanPhone, d.birth_date || null, (d.email || '').trim() || null,
            d.address || null, type, start, amount, 'Саморегистрация через сайт'
        ]);
        const clientId = cRes.lastID;

        await run(`
            INSERT INTO memberships (client_id, type, start_date, end_date, price, status)
            VALUES (?, ?, ?, ?, ?, 'active')
        `, [clientId, type, start, end, amount]);

        const hash = bcrypt.hashSync(String(d.password), bcrypt.genSaltSync(10));
        const uRes = await run(
            `INSERT INTO users (username, password, role, club_id, client_id) VALUES (?, ?, 'client', ?, ?)`,
            [login, hash, d.club_id, clientId]
        );

        return { userId: uRes.lastID, clientId, membership_end: end };
    },

    // Поиск существующей карточки клиента для привязки учётной записи
    findClientForLink: async ({ club_id, full_name, phone }) => {
        const cleanPhone = (phone || '').trim();
        if (!club_id || !cleanPhone) return null;
        return get(`SELECT * FROM clients WHERE club_id = ? AND phone = ?`, [club_id, cleanPhone]);
    },

    createClientAccountForExisting: async (d) => {
        const login = (d.username || '').trim();
        const cleanPhone = (d.phone || '').trim();
        if (!login) throw new Error('Укажите логин');
        if (login.length < 3) throw new Error('Логин должен быть не короче 3 символов');
        if (!d.password || String(d.password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        if (d.password !== d.confirm_password) throw new Error('Пароли не совпадают');
        if (!d.club_id) throw new Error('Выберите клуб');
        if (!cleanPhone) throw new Error('Укажите телефон из карты клиента');

        const dupLogin = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (dupLogin) throw new Error('Пользователь с таким логином уже существует');

        const client = await database.findClientForLink({ club_id: d.club_id, phone: cleanPhone });
        if (!client) throw new Error('Клиент с таким телефоном в выбранном клубе не найден. Уточните телефон у администратора.');
        if (client.user_id) throw new Error('К этому клиенту уже привязана учётная запись');

        const hash = bcrypt.hashSync(String(d.password), bcrypt.genSaltSync(10));
        const uRes = await run(
            `INSERT INTO users (username, password, role, club_id, client_id) VALUES (?, ?, 'client', ?, ?)`,
            [login, hash, client.club_id, client.id]
        );
        return { userId: uRes.lastID, clientId: client.id };
    },

    linkUserToClient: (userId, clientId) => run(`UPDATE users SET client_id = ? WHERE id = ?`, [clientId, userId]),

    getUserByClientId: (clientId) => get(`SELECT * FROM users WHERE client_id = ? AND role = 'client'`, [clientId]),

    getClientIdByUserId: (userId) => get(`SELECT client_id FROM users WHERE id = ?`, [userId]),

    // Данные личного кабинета: абонемент, деньги, посещаемость
    getClientPortalData: async (clientId) => {
    const client = await get(`
        SELECT ${CLIENT_COLUMNS}
        FROM clients c
        LEFT JOIN clubs cl ON c.club_id = cl.id
        LEFT JOIN users u ON c.created_by = u.id
        WHERE c.id = ?
        `, [clientId]);
        if (!client) return null;

        const passCode = await ensureClientPassCode(clientId);
        const welcome = await createClientNotification(
            clientId,
            'welcome',
            'Добро пожаловать в личный кабинет',
            'Вам начислено 100 приветственных бонусов. Их можно списать при продлении абонемента.',
            `welcome-${clientId}`
        );
        if (welcome && welcome.changes) {
            client.bonus_balance = await addBonusTransaction(clientId, 100, 'Приветственные бонусы');
        }

        const memberships = await database.getClientMemberships(clientId);
        const payments = await database.getClientPayments(clientId);
        const visits = await database.getClientVisits(clientId);

        const end = client.membership_end_date;
        const daysLeft = end
            ? (await get(`SELECT CAST(julianday(?) - julianday(DATE('now','localtime')) AS INTEGER) AS d`, [end]) || {}).d
            : null;

        const stats = await get(`
            SELECT
                COUNT(*) AS total_visits,
                SUM(CASE WHEN visit_date >= DATE('now','localtime','-6 days') THEN 1 ELSE 0 END) AS visits_7d,
                SUM(CASE WHEN visit_date >= DATE('now','localtime','-29 days') THEN 1 ELSE 0 END) AS visits_30d,
                MAX(visit_date) AS last_visit
            FROM visits WHERE client_id = ?
        `, [clientId]);

        const byMonth = await all(`
            SELECT strftime('%Y-%m', visit_date) AS m, COUNT(*) AS cnt
            FROM visits
            WHERE client_id = ? AND visit_date >= DATE('now','localtime','-11 months','start of month')
            GROUP BY m ORDER BY m
        `, [clientId]);

        const byWeekday = await all(`
            SELECT CAST(strftime('%w', visit_date) AS INTEGER) AS wd, COUNT(*) AS cnt
            FROM visits WHERE client_id = ?
            GROUP BY wd ORDER BY wd
        `, [clientId]);

        const totalPaid = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
        const paidThisMonth = payments
            .filter(p => String(p.payment_date || '').slice(0, 7) === todayStr().slice(0, 7))
            .reduce((s, p) => s + Number(p.amount || 0), 0);

        // Платежи по месяцам за последний год (с нулями, чтобы график не «прыгал»)
        const monthKeys = [];
        const now = new Date();
        for (let i = 11; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
        }
        const paymentsByMonthMap = new Map(monthKeys.map(m => [m, 0]));
        payments.forEach(p => {
            const m = String(p.payment_date || '').slice(0, 7);
            if (paymentsByMonthMap.has(m)) {
                paymentsByMonthMap.set(m, paymentsByMonthMap.get(m) + Number(p.amount || 0));
            }
        });

        // Способы оплаты клиента: сумма и количество по каждому
        const methodsMap = new Map();
        payments.forEach(p => {
            const method = p.payment_method || 'cash';
            const item = methodsMap.get(method) || { method, total: 0, count: 0 };
            item.total += Number(p.amount || 0);
            item.count += 1;
            methodsMap.set(method, item);
        });

        // Теплокарта активности за 12 недель + серия дней подряд
        const visitCounts = new Map();
        visits.forEach(v => {
            const d = String(v.visit_date || '').slice(0, 10);
            if (d) visitCounts.set(d, (visitCounts.get(d) || 0) + 1);
        });
        const heatmap = [];
        for (let i = 83; i >= 0; i--) {
            const d = addDays(todayStr(), -i);
            heatmap.push({ date: d, count: visitCounts.get(d) || 0 });
        }
        let streak = 0;
        let cursor = visitCounts.has(todayStr()) ? todayStr() : addDays(todayStr(), -1);
        while (visitCounts.has(cursor)) {
            streak += 1;
            cursor = addDays(cursor, -1);
        }

        // Цель недели: тренировки с понедельника по сегодня
        const mondayOffset = (new Date().getDay() + 6) % 7;
        const weekStart = addDays(todayStr(), -mondayOffset);
        const visitsThisWeek = visits.filter(v => String(v.visit_date || '').slice(0, 10) >= weekStart).length;

        // Прогресс текущего абонемента для кольца срока
        const currentMembership = memberships.find(m => m.status === 'active') || memberships[0] || null;
        let membershipProgress = null;
        if (currentMembership && currentMembership.start_date && currentMembership.end_date) {
            const totalDays = Math.max(1, Math.round(
                (new Date(currentMembership.end_date) - new Date(currentMembership.start_date)) / 86400000
            ));
            const elapsedDays = Math.round(
                (new Date(todayStr()) - new Date(currentMembership.start_date)) / 86400000
            );
            membershipProgress = Math.min(100, Math.max(0, Math.round((elapsedDays / totalDays) * 100)));
        }

        const visitsTotal = stats ? Number(stats.total_visits || 0) : 0;

        if (client.status === 'active' && daysLeft !== null && daysLeft >= 0 && daysLeft <= 7 && end) {
            await createClientNotification(
                clientId,
                'expiry',
                'Абонемент скоро закончится',
                `Срок действия истекает ${end}. Продлите абонемент в личном кабинете, чтобы не прерывать тренировки.`,
                `expiry-${clientId}-${end}`
            );
        }
        if (client.status === 'expired' && end) {
            await createClientNotification(
                clientId,
                'expiry',
                'Срок абонемента истёк',
                'Оплатите продление в личном кабинете, чтобы снова отмечать визиты и записываться на тренировки.',
                `expired-${clientId}-${end}`
            );
        }

        const notifications = await database.getClientNotifications(clientId, 20);
        const bonusTransactions = await all(`
            SELECT id, points, reason, payment_id, created_at
            FROM bonus_transactions
            WHERE client_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 10
        `, [clientId]);
        const upcomingClasses = await database.getPortalClasses(clientId, client.club_id);
        const availablePromos = await all(`
            SELECT p.code, p.discount_percent, p.description, p.valid_until
            FROM promo_codes p
            WHERE p.is_active = 1
              AND (p.valid_until IS NULL OR p.valid_until >= DATE('now', 'localtime'))
              AND NOT EXISTS (
                  SELECT 1 FROM promo_redemptions r
                  WHERE r.promo_id = p.id AND r.client_id = ?
              )
            ORDER BY p.discount_percent DESC, p.code
        `, [clientId]);
        const freezeUsedDays = Number(client.freeze_used_days) || 0;

        return {
            client,
            pass: { code: passCode },
            notifications,
            bonus_transactions: bonusTransactions,
            upcoming_classes: upcomingClasses,
            available_promos: availablePromos,
            current_membership: currentMembership,
            memberships: memberships.slice(0, 12),
            payments: payments.slice(0, 20),
            visits: visits.slice(0, 30),
            summary: {
                days_left: daysLeft,
                membership_progress: membershipProgress,
                total_paid: totalPaid,
                paid_this_month: paidThisMonth,
                payments_count: payments.length,
                avg_cost_per_visit: visitsTotal > 0 ? Math.round(totalPaid / visitsTotal) : null,
                visits_total: visitsTotal,
                visits_7d: stats ? Number(stats.visits_7d || 0) : 0,
                visits_30d: stats ? Number(stats.visits_30d || 0) : 0,
                visits_this_week: visitsThisWeek,
                weekly_goal: 3,
                streak,
                last_visit: stats ? stats.last_visit : null,
                visits_by_month: byMonth.map(r => ({ m: r.m, cnt: Number(r.cnt) })),
                visits_by_weekday: byWeekday.map(r => ({ wd: Number(r.wd), cnt: Number(r.cnt) })),
                payments_by_month: monthKeys.map(m => ({ month: m, total: paymentsByMonthMap.get(m) })),
                payment_methods: [...methodsMap.values()].sort((a, b) => b.total - a.total),
                heatmap,
                bonus_balance: Number(client.bonus_balance) || 0,
                unread_notifications: notifications.filter(n => !n.is_read).length,
                freeze_used_days: freezeUsedDays,
                freeze_days_left: Math.max(0, 30 - freezeUsedDays)
            }
        };
    },

    ensureClientPassCode: (clientId) => ensureClientPassCode(clientId),

    createClientNotification: (clientId, type, title, message, dedupeKey = null) =>
        createClientNotification(clientId, type, title, message, dedupeKey),

    getClientNotifications: (clientId, limit = 20) => all(`
        SELECT id, type, title, message, is_read, created_at
        FROM client_notifications
        WHERE client_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?
    `, [clientId, Number(limit) || 20]),

    markNotificationRead: async (clientId, notificationId) => {
        const result = await run(
            `UPDATE client_notifications SET is_read = 1 WHERE id = ? AND client_id = ?`,
            [notificationId, clientId]
        );
        if (!result.changes) throw new Error('Уведомление не найдено');
        return result;
    },

    markAllNotificationsRead: (clientId) => run(
        `UPDATE client_notifications SET is_read = 1 WHERE client_id = ? AND is_read = 0`,
        [clientId]
    ),

    validatePromo: async (clientId, code, membershipType) => {
        const type = MEMBERSHIP_MONTHS[membershipType] ? membershipType : 'monthly';
        const baseAmount = MEMBERSHIP_PRICES[type];
        const promo = await validatePromoForClient(clientId, code, baseAmount);
        if (!promo) throw new Error('Введите промокод');
        return {
            code: promo.code,
            discount_percent: Number(promo.discount_percent),
            description: promo.description,
            base_amount: baseAmount,
            discount_amount: promo.discount_amount,
            final_amount: baseAmount - promo.discount_amount
        };
    },

    getPortalClasses: async (clientId, clubId) => {
        const dates = Array.from({ length: 7 }, (_, i) => addDays(todayStr(), i));
        const classes = await all(
            `SELECT * FROM group_classes WHERE club_id = ? ORDER BY day_of_week, start_time`,
            [clubId]
        );
        if (!classes.length) return [];

        const counts = await all(`
            SELECT class_id, booking_date, COUNT(*) AS cnt
            FROM class_bookings
            WHERE status = 'active' AND booking_date BETWEEN ? AND ?
            GROUP BY class_id, booking_date
        `, [dates[0], dates[6]]);
        const own = await all(`
            SELECT * FROM class_bookings
            WHERE client_id = ? AND status = 'active' AND booking_date BETWEEN ? AND ?
        `, [clientId, dates[0], dates[6]]);
        const countMap = new Map(counts.map(r => [`${r.class_id}|${r.booking_date}`, Number(r.cnt) || 0]));
        const ownMap = new Map(own.map(r => [`${r.class_id}|${r.booking_date}`, r]));
        const nowTime = nowTimeStr().slice(0, 5);
        const occurrences = [];

        dates.forEach(date => {
            const [y, m, d] = date.split('-').map(Number);
            const weekday = ((new Date(y, m - 1, d).getDay() + 6) % 7) + 1;
            classes
                .filter(c => Number(c.day_of_week) === weekday)
                .forEach(c => {
                    const capacity = Number(c.capacity) || 20;
                    const bookedCount = countMap.get(`${c.id}|${date}`) || 0;
                    const ownBooking = ownMap.get(`${c.id}|${date}`) || null;
                    occurrences.push({
                        ...c,
                        class_id: c.id,
                        booking_date: date,
                        capacity,
                        booked_count: bookedCount,
                        spots_left: Math.max(0, capacity - bookedCount),
                        is_booked: Boolean(ownBooking),
                        booking_id: ownBooking ? ownBooking.id : null,
                        has_started: date === todayStr() && String(c.start_time) <= nowTime
                    });
                });
        });

        return occurrences.sort((a, b) =>
            `${a.booking_date}${a.start_time}`.localeCompare(`${b.booking_date}${b.start_time}`)
        );
    },

    bookGroupClass: async (clientId, classId, date) => {
        const client = await get(`SELECT * FROM clients WHERE id = ?`, [clientId]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status === 'frozen') throw new Error('Абонемент заморожен: сначала разморозьте его');
        if (client.status !== 'active') throw new Error('Записаться можно только с активным абонементом');
        const membershipEnd = await get(
            `SELECT MAX(end_date) AS end_date FROM memberships WHERE client_id = ?`,
            [clientId]
        );
        if (!membershipEnd || !membershipEnd.end_date || membershipEnd.end_date < todayStr()) {
            throw new Error('Срок абонемента истёк: сначала продлите его');
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('Выберите дату занятия');
        if (date < todayStr() || date > addDays(todayStr(), 6)) {
            throw new Error('Записаться можно только на ближайшие 7 дней');
        }

        const cls = await get(`SELECT * FROM group_classes WHERE id = ?`, [classId]);
        if (!cls || Number(cls.club_id) !== Number(client.club_id)) {
            throw new Error('Занятие не найдено в вашем клубе');
        }
        const [y, m, d] = date.split('-').map(Number);
        const weekday = ((new Date(y, m - 1, d).getDay() + 6) % 7) + 1;
        if (Number(cls.day_of_week) !== weekday) throw new Error('В выбранный день этого занятия нет');
        if (date === todayStr() && String(cls.start_time) <= nowTimeStr().slice(0, 5)) {
            throw new Error('Занятие уже началось');
        }

        const existing = await get(`
            SELECT id FROM class_bookings
            WHERE class_id = ? AND client_id = ? AND booking_date = ? AND status = 'active'
        `, [classId, clientId, date]);
        if (existing) throw new Error('Вы уже записаны на это занятие');

        const countRow = await get(`
            SELECT COUNT(*) AS cnt FROM class_bookings
            WHERE class_id = ? AND booking_date = ? AND status = 'active'
        `, [classId, date]);
        const bookedCount = Number(countRow && countRow.cnt) || 0;
        const capacity = Number(cls.capacity) || 20;
        if (bookedCount >= capacity) throw new Error('Свободных мест на это занятие не осталось');

        const result = await run(`
            INSERT INTO class_bookings (class_id, client_id, booking_date, status)
            VALUES (?, ?, ?, 'active')
        `, [classId, clientId, date]);
        await createClientNotification(
            clientId,
            'class_booking',
            'Вы записаны на групповую тренировку',
            `${cls.title}: ${date} в ${cls.start_time}${cls.room ? `, ${cls.room}` : ''}.`,
            `class-booking-${result.lastID}`
        );
        return {
            booking_id: result.lastID,
            class_id: cls.id,
            booking_date: date,
            title: cls.title,
            start_time: cls.start_time,
            end_time: cls.end_time,
            spots_left: capacity - bookedCount - 1
        };
    },

    cancelGroupClassBooking: async (clientId, bookingId) => {
        const booking = await get(`
            SELECT cb.*, gc.title, gc.start_time, gc.end_time
            FROM class_bookings cb
            JOIN group_classes gc ON gc.id = cb.class_id
            WHERE cb.id = ? AND cb.client_id = ?
        `, [bookingId, clientId]);
        if (!booking) throw new Error('Запись не найдена');
        if (booking.status !== 'active') throw new Error('Эта запись уже отменена');
        if (booking.booking_date < todayStr() ||
            (booking.booking_date === todayStr() && String(booking.start_time) <= nowTimeStr().slice(0, 5))) {
            throw new Error('Нельзя отменить уже начавшееся занятие');
        }
        await run(
            `UPDATE class_bookings SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [bookingId]
        );
        await createClientNotification(
            clientId,
            'class_booking',
            'Запись на тренировку отменена',
            `${booking.title}: ${booking.booking_date} в ${booking.start_time}.`,
            `class-booking-cancelled-${bookingId}`
        );
        return { booking_id: Number(bookingId), title: booking.title, booking_date: booking.booking_date };
    },

    getClientByPassCode: async (code) => {
        const normalized = String(code || '')
            .trim()
            .toUpperCase()
            .replace(/^FITNESS-PASS:/, '')
            .replace(/\s+/g, '');
        if (!normalized) return null;
        return get(`
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON c.created_by = u.id
            WHERE UPPER(c.pass_code) = ?
        `, [normalized]);
    },

    authenticateUser: (username, password) => new Promise((resolve, reject) => {
        db.get('SELECT * FROM users WHERE username = ?', [username], (err, user) => {
            if (err) reject(err);
            else if (user && bcrypt.compareSync(password, user.password)) resolve(user);
            else resolve(null);
        });
    }),

    // ===== КЛИЕНТЫ =====
    getAllClients: (clubId = null) => {
        let sql = `
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON c.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY c.created_at DESC, c.id DESC`;
        return all(sql, params);
    },

    getClientById: (id) => get(`
        SELECT ${CLIENT_COLUMNS}
        FROM clients c
        LEFT JOIN clubs cl ON c.club_id = cl.id
        LEFT JOIN users u ON c.created_by = u.id
        WHERE c.id = ?
    `, [id]),

    createClient: async (clientData) => {
        const {
            club_id, full_name, phone, birth_date, email, address,
            membership_type, start_date, price, notes, created_by
        } = clientData;

        if (!club_id) throw new Error('Не указан клуб');
        if (!full_name || !String(full_name).trim()) throw new Error('Укажите ФИО клиента');
        if (!phone || !String(phone).trim()) throw new Error('Укажите телефон клиента');

        const club = await get(`SELECT id FROM clubs WHERE id = ? AND status = 'active'`, [club_id]);
        if (!club) throw new Error('Клуб не найден');

        const cleanPhone = String(phone).trim();
        const dup = await get(`SELECT id FROM clients WHERE club_id = ? AND phone = ?`, [club_id, cleanPhone]);
        if (dup) throw new Error('Клиент с таким телефоном уже есть в этом клубе');

        const type = MEMBERSHIP_MONTHS[membership_type] ? membership_type : 'monthly';
        const start = start_date || todayStr();
        const amount = Number(price) > 0 ? Number(price) : MEMBERSHIP_PRICES[type];

        const result = await run(`
            INSERT INTO clients (
                club_id, full_name, phone, birth_date, email, address,
                membership_type, start_date, price, notes, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            club_id, String(full_name).trim(), cleanPhone, birth_date || null, email || null, address || null,
            type, start, amount, notes || null, created_by || null
        ]);

        const clientId = result.lastID;
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);
        await run(`
            INSERT INTO memberships (client_id, type, start_date, end_date, price, status)
            VALUES (?, ?, ?, ?, ?, 'active')
        `, [clientId, type, start, end, amount]);

        return { lastID: clientId, membership_end: end };
    },

    updateClient: async (id, clientData) => {
        const allowed = ['club_id', 'full_name', 'phone', 'birth_date', 'email', 'address',
            'membership_type', 'status', 'notes', 'start_date', 'price'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (clientData[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(clientData[f] === '' ? null : clientData[f]);
            }
        }
        if (clientData.status === 'active') {
            sets.push(`frozen_at = NULL`, `freeze_until = NULL`);
        }
        if (!sets.length) return { changes: 0 };
        sets.push(`updated_at = CURRENT_TIMESTAMP`);
        params.push(id);
        return run(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClient: (id) => run('DELETE FROM clients WHERE id = ?', [id]),

    freezeClient: async (id, until = null, options = {}) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status === 'frozen') throw new Error('Абонемент уже заморожен');
        if (client.status !== 'active') throw new Error('Заморозить можно только активный абонемент');
        const membershipEnd = await get(
            `SELECT MAX(end_date) AS end_date FROM memberships WHERE client_id = ?`,
            [id]
        );
        if (!membershipEnd || !membershipEnd.end_date || membershipEnd.end_date < todayStr()) {
            throw new Error('Срок абонемента истёк: сначала продлите его');
        }
        if (options.selfService && !until) throw new Error('Выберите дату окончания заморозки');

        let freezeDays = 0;
        const usedDays = Number(client.freeze_used_days) || 0;
        if (until) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error('Некорректная дата заморозки');
            freezeDays = daysBetweenDates(todayStr(), until);
            if (freezeDays < 1) throw new Error('Дата окончания заморозки должна быть позже сегодняшнего дня');
            if (usedDays + freezeDays > 30) {
                throw new Error(`Доступно ещё ${Math.max(0, 30 - usedDays)} дн. заморозки из 30`);
            }
        }

        await run(`
            UPDATE clients
            SET status = 'frozen',
                frozen_at = DATE('now', 'localtime'),
                freeze_until = ?,
                freeze_used_days = COALESCE(freeze_used_days, 0) + ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [until || null, freezeDays, id]);
        await createClientNotification(
            id,
            'freeze',
            'Абонемент заморожен',
            until
                ? `Заморозка действует до ${until}. После разморозки срок абонемента сдвинется на дни заморозки.`
                : 'Абонемент заморожен администратором клуба.'
        );
        return {
            until: until || null,
            freeze_days: freezeDays,
            freeze_used_days: usedDays + freezeDays,
            freeze_days_left: Math.max(0, 30 - usedDays - freezeDays)
        };
    },

    unfreezeClient: async (id) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status !== 'frozen') throw new Error('Абонемент не заморожен');

        let days = 0;
        if (client.frozen_at) {
            const row = await get(
                `SELECT CAST(julianday(DATE('now', 'localtime')) - julianday(?) AS INTEGER) AS days`,
                [client.frozen_at]
            );
            days = Math.max(0, row ? row.days : 0);
        }
        if (days > 0) {
            await run(`
                UPDATE memberships SET end_date = date(end_date, ?)
                WHERE id = (SELECT id FROM memberships WHERE client_id = ? ORDER BY end_date DESC LIMIT 1)
            `, [`+${days} days`, id]);
        }

        const plannedDays = client.frozen_at && client.freeze_until
            ? Math.max(0, daysBetweenDates(client.frozen_at, client.freeze_until))
            : 0;
        const usedAfter = plannedDays > 0
            ? Math.max(0, (Number(client.freeze_used_days) || 0) + days - plannedDays)
            : Number(client.freeze_used_days) || 0;
        await run(`
            UPDATE clients
            SET status = 'active', frozen_at = NULL, freeze_until = NULL,
                freeze_used_days = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [usedAfter, id]);
        await createClientNotification(
            id,
            'freeze',
            'Абонемент снова активен',
            days > 0
                ? `Заморозка завершена, срок абонемента продлён на ${days} дн.`
                : 'Заморозка завершена, можно снова тренироваться.'
        );
        return {
            days_extended: days,
            freeze_used_days: usedAfter,
            freeze_days_left: Math.max(0, 30 - usedAfter)
        };
    },

    renewMembership: async (clientId, d) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [clientId]);
        if (!client) throw new Error('Клиент не найден');

        const type = MEMBERSHIP_MONTHS[d.membership_type] ? d.membership_type : 'monthly';
        const baseAmount = Number(d.price) > 0 ? Number(d.price) : MEMBERSHIP_PRICES[type];
        const promo = d.promo_code
            ? await validatePromoForClient(clientId, d.promo_code, baseAmount)
            : null;
        if (promo && !d.payment_method) throw new Error('Промокод можно применить только при оплате');
        const promoDiscount = promo ? promo.discount_amount : 0;

        const bonusSpent = Math.trunc(Number(d.bonus_spent) || 0);
        if (bonusSpent < 0) throw new Error('Количество бонусов не может быть отрицательным');
        if (bonusSpent > 0 && !d.payment_method) throw new Error('Бонусы можно списать только при оплате');
        const bonusBalance = Number(client.bonus_balance) || 0;
        if (bonusSpent > bonusBalance) throw new Error('Недостаточно бонусов');
        const maxBonus = Math.floor((baseAmount - promoDiscount) * 0.2);
        if (bonusSpent > maxBonus) {
            throw new Error(`Бонусами можно оплатить не более 20% суммы: максимум ${maxBonus} бонусов`);
        }

        const amount = Math.max(0, baseAmount - promoDiscount - bonusSpent);
        const discountAmount = promoDiscount + bonusSpent;
        const bonusEarned = d.payment_method ? Math.floor(amount * 0.05) : 0;

        const last = await get('SELECT MAX(end_date) AS end_date FROM memberships WHERE client_id = ?', [clientId]);
        let start = todayStr();
        if (last && last.end_date && last.end_date >= start) start = addDays(last.end_date, 1);
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);

        await run(`UPDATE memberships SET status = 'replaced' WHERE client_id = ? AND status = 'active'`, [clientId]);
        const m = await run(`
            INSERT INTO memberships (
                client_id, type, start_date, end_date, price, status,
                base_price, discount_amount, promo_code, bonus_spent, bonus_earned
            ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
        `, [
            clientId, type, start, end, amount,
            baseAmount, discountAmount, promo ? promo.code : null, bonusSpent, bonusEarned
        ]);
        await run(`
            UPDATE clients SET membership_type = ?, start_date = ?, price = ?, status = 'active',
                frozen_at = NULL, freeze_until = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [type, start, amount, clientId]);

        let paymentId = null;
        let nextBonusBalance = bonusBalance;
        if (d.payment_method) {
            const p = await run(`
                INSERT INTO payments (
                    client_id, amount, payment_date, payment_method, description, created_by,
                    base_amount, discount_amount, promo_code, bonus_spent, bonus_earned
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                clientId, amount, todayStr(), d.payment_method,
                d.description || 'Продление абонемента', d.created_by || null,
                baseAmount, discountAmount, promo ? promo.code : null, bonusSpent, bonusEarned
            ]);
            paymentId = p.lastID;

            if (promo) {
                await run(`
                    INSERT INTO promo_redemptions (promo_id, client_id, payment_id, discount_amount)
                    VALUES (?, ?, ?, ?)
                `, [promo.id, clientId, paymentId, promoDiscount]);
                await run(`UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?`, [promo.id]);
            }
            if (bonusSpent > 0) {
                nextBonusBalance = await addBonusTransaction(
                    clientId, -bonusSpent, 'Списание бонусов при продлении абонемента', paymentId
                );
            }
            if (bonusEarned > 0) {
                nextBonusBalance = await addBonusTransaction(
                    clientId, bonusEarned, 'Бонусы за оплату абонемента (5%)', paymentId
                );
            }
            await createClientNotification(
                clientId,
                'payment',
                'Оплата прошла, абонемент продлён',
                `Новый срок действия: до ${end}. Сумма оплаты: ${amount.toLocaleString('ru-RU')} ₽.` +
                    (bonusEarned > 0 ? ` Начислено ${bonusEarned} бонусов.` : ''),
                `payment-${paymentId}`
            );
        }

        return {
            membership_id: m.lastID,
            start_date: start,
            end_date: end,
            type,
            price: amount,
            base_price: baseAmount,
            discount_amount: discountAmount,
            promo_code: promo ? promo.code : null,
            promo_discount: promoDiscount,
            bonus_spent: bonusSpent,
            bonus_earned: bonusEarned,
            bonus_balance: nextBonusBalance,
            payment_id: paymentId
        };
    },

    getClientMemberships: (clientId) => all(`
        SELECT m.id, m.client_id, m.type, m.start_date, m.end_date, m.price, m.created_at,
               m.base_price, m.discount_amount, m.promo_code, m.bonus_spent, m.bonus_earned,
               CASE WHEN m.status = 'active' AND m.end_date < DATE('now', 'localtime')
                    THEN 'expired' ELSE m.status END AS status
        FROM memberships m
        WHERE m.client_id = ?
        ORDER BY m.start_date DESC, m.id DESC
    `, [clientId]),

    // ===== ПЛАТЕЖИ =====
    addPayment: async (paymentData) => {
        const { client_id, amount, payment_method, description, created_by, payment_date } = paymentData;
        const client = await get('SELECT id FROM clients WHERE id = ?', [client_id]);
        if (!client) throw new Error('Клиент не найден');
        const sum = Number(amount);
        if (!Number.isFinite(sum) || sum <= 0) throw new Error('Укажите корректную сумму платежа');
        return run(`
            INSERT INTO payments (client_id, amount, payment_date, payment_method, description, created_by)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [client_id, sum, payment_date || todayStr(), payment_method || 'cash', description || null, created_by || null]);
    },

    getClientPayments: (clientId) => all(`
        SELECT p.*, u.username AS created_by_name
        FROM payments p
        LEFT JOIN users u ON p.created_by = u.id
        WHERE p.client_id = ?
        ORDER BY p.payment_date DESC, p.id DESC
    `, [clientId]),

    getAllPayments: ({ clubId = null, limit = 300 } = {}) => {
        let sql = `
            SELECT p.id, p.client_id, p.amount, p.payment_date, p.payment_method, p.description,
                   p.base_amount, p.discount_amount, p.promo_code, p.bonus_spent, p.bonus_earned,
                   p.created_by, p.created_at, c.full_name, cl.name AS club_name, u.username AS created_by_name
            FROM payments p
            JOIN clients c ON p.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON p.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY p.payment_date DESC, p.id DESC LIMIT ?`;
        params.push(Number(limit) || 300);
        return all(sql, params);
    },

    // ===== ПОСЕЩЕНИЯ =====
    addVisit: async (visitData) => {
        const { client_id, created_by } = visitData;
        const client = await get(`
            SELECT c.id, COALESCE(c.bonus_balance, 0) AS bonus_balance,
                   ${CLIENT_STATUS_SQL} AS status
            FROM clients c WHERE c.id = ?
        `, [client_id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status === 'frozen') throw new Error('Абонемент заморожен — посещение недоступно');
        if (client.status === 'expired') throw new Error('Срок действия абонемента истёк — продлите абонемент');
        if (client.status === 'inactive') throw new Error('Клиент неактивен');

        const todayVisit = await get(
            `SELECT id FROM visits WHERE client_id = ? AND visit_date = ? LIMIT 1`,
            [client_id, todayStr()]
        );
        const result = await run(
            `INSERT INTO visits (client_id, visit_date, check_in_time, created_by) VALUES (?, ?, ?, ?)`,
            [client_id, todayStr(), nowTimeStr(), created_by || null]
        );

        let bonusEarned = 0;
        let bonusBalance = Number(client.bonus_balance) || 0;
        if (!todayVisit) {
            bonusEarned = 10;
            bonusBalance = await addBonusTransaction(
                client_id,
                bonusEarned,
                'Бонусы за посещение клуба'
            );
            await createClientNotification(
                client_id,
                'bonus',
                'Начислены бонусы за тренировку',
                `+${bonusEarned} бонусов. Текущий баланс: ${bonusBalance}.`,
                `visit-bonus-${client_id}-${todayStr()}`
            );
        }

        return {
            lastID: result.lastID,
            changes: result.changes,
            bonus_earned: bonusEarned,
            bonus_balance: bonusBalance
        };
    },

    getClientVisits: (clientId) => all(`
        SELECT v.*, u.username AS created_by_name
        FROM visits v
        LEFT JOIN users u ON v.created_by = u.id
        WHERE v.client_id = ?
        ORDER BY v.visit_date DESC, v.check_in_time DESC, v.id DESC
    `, [clientId]),

    getAllVisits: ({ clubId = null, limit = 150 } = {}) => {
        let sql = `
            SELECT v.id, v.client_id, v.visit_date, v.check_in_time, v.created_by,
                   c.full_name, cl.name AS club_name, u.username AS created_by_name
            FROM visits v
            JOIN clients c ON v.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON v.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY v.visit_date DESC, v.check_in_time DESC, v.id DESC LIMIT ?`;
        params.push(Number(limit) || 150);
        return all(sql, params);
    },

    searchClients: (query, clubId = null) => {
        const searchTerm = `%${query}%`;
        let sql = `
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON c.created_by = u.id
            WHERE (c.full_name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)
        `;
        const params = [searchTerm, searchTerm, searchTerm];
        if (clubId) {
            sql += ` AND c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY c.full_name LIMIT 50`;
        return all(sql, params);
    },

    // ===== СТАТИСТИКА =====
    getStatistics: async (clubId = null) => {
        const clubWhere = clubId ? 'WHERE c.club_id = ?' : '';
        const clubParams = clubId ? [clubId] : [];

        const clients = await get(`
            SELECT
                COUNT(*) AS total_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END) AS active_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) IN ('frozen', 'inactive') THEN 1 ELSE 0 END) AS frozen_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'expired' THEN 1 ELSE 0 END) AS expired_clients
            FROM clients c ${clubWhere}
        `, clubParams);

        const visits = await get(`
            SELECT SUM(CASE WHEN v.visit_date = DATE('now', 'localtime') THEN 1 ELSE 0 END) AS total_visits_today
            FROM visits v JOIN clients c ON v.client_id = c.id ${clubWhere}
        `, clubParams);

        const pay = await get(`
            SELECT COALESCE(SUM(p.amount), 0) AS total_payments_month
            FROM payments p JOIN clients c ON p.client_id = c.id
            WHERE strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime')
            ${clubId ? 'AND c.club_id = ?' : ''}
        `, clubParams);

        const expiring = await database.getExpiringMemberships(clubId);
        const clubs = await get(`SELECT COUNT(*) AS total_clubs FROM clubs WHERE status = 'active'`);

        return {
            clients: {
                total_clients: clients.total_clients || 0,
                active_clients: clients.active_clients || 0,
                frozen_clients: clients.frozen_clients || 0,
                expired_clients: clients.expired_clients || 0
            },
            visits_today: visits.total_visits_today || 0,
            monthly_income: pay.total_payments_month || 0,
            expiring_soon: expiring,
            total_clubs: clubs.total_clubs || 0
        };
    },

    getDashboard: async (clubId = null) => {
        const cw = clubId ? 'WHERE c.club_id = ?' : '';
        const cp = clubId ? [clubId] : [];

        const clients = await get(`
            SELECT
                COUNT(*) AS total_clients,
                COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END), 0) AS active_clients,
                COALESCE(SUM(CASE WHEN c.status = 'frozen' THEN 1 ELSE 0 END), 0) AS frozen_clients,
                COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'expired' THEN 1 ELSE 0 END), 0) AS expired_clients,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', c.created_at) = strftime('%Y-%m', 'now', 'localtime') THEN 1 ELSE 0 END), 0) AS new_this_month
            FROM clients c ${cw}
        `, cp);

        const visits = await get(`
            SELECT
                COALESCE(SUM(CASE WHEN v.visit_date = DATE('now', 'localtime') THEN 1 ELSE 0 END), 0) AS today,
                COALESCE(SUM(CASE WHEN v.visit_date = DATE('now', 'localtime', '-1 day') THEN 1 ELSE 0 END), 0) AS yesterday
            FROM visits v JOIN clients c ON v.client_id = c.id ${cw}
        `, cp);

        const revenue = await get(`
            SELECT
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime') THEN p.amount ELSE 0 END), 0) AS this_month,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime', '-1 month') THEN p.amount ELSE 0 END), 0) AS prev_month,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime') THEN 1 ELSE 0 END), 0) AS payments_this_month
            FROM payments p JOIN clients c ON p.client_id = c.id ${cw}
        `, cp);

        const revenueByMonth = await all(`
            WITH RECURSIVE months(m) AS (
                SELECT strftime('%Y-%m', 'now', 'localtime', 'start of month', '-11 months')
                UNION ALL
                SELECT strftime('%Y-%m', m || '-01', '+1 month') FROM months WHERE m < strftime('%Y-%m', 'now', 'localtime')
            )
            SELECT m.m AS month,
                   COALESCE(SUM(CASE WHEN ? IS NULL OR c.club_id = ? THEN p.amount ELSE 0 END), 0) AS revenue
            FROM months m
            LEFT JOIN payments p ON strftime('%Y-%m', p.payment_date) = m.m
            LEFT JOIN clients c ON p.client_id = c.id
            GROUP BY m.m ORDER BY m.m
        `, [clubId, clubId]);

        const visitsByDay = await all(`
            WITH RECURSIVE days(d) AS (
                SELECT date('now', 'localtime', '-13 days')
                UNION ALL SELECT date(d, '+1 day') FROM days WHERE d < date('now', 'localtime')
            )
            SELECT d AS date,
                   COUNT(CASE WHEN ? IS NULL OR c.club_id = ? THEN v.id END) AS count
            FROM days
            LEFT JOIN visits v ON v.visit_date = d
            LEFT JOIN clients c ON v.client_id = c.id
            GROUP BY d ORDER BY d
        `, [clubId, clubId]);

        const clientsByClub = await all(`
            SELECT cl.id, cl.name,
                   COUNT(c.id) AS clients_count,
                   COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END), 0) AS active_count
            FROM clubs cl
            LEFT JOIN clients c ON c.club_id = cl.id
            WHERE cl.status = 'active' ${clubId ? 'AND cl.id = ?' : ''}
            GROUP BY cl.id ORDER BY clients_count DESC, cl.name
        `, cp);

        const paymentMethods = await all(`
            SELECT p.payment_method AS method, COUNT(*) AS count, SUM(p.amount) AS total
            FROM payments p JOIN clients c ON p.client_id = c.id
            WHERE strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime')
            ${clubId ? 'AND c.club_id = ?' : ''}
            GROUP BY p.payment_method ORDER BY total DESC
        `, cp);

        const activity = await all(`
            SELECT * FROM (
                SELECT 'visit' AS type, v.id AS id, v.visit_date AS date, v.check_in_time AS time,
                       c.id AS client_id, c.full_name AS full_name, cl.name AS club_name,
                       NULL AS amount, NULL AS description
                FROM visits v
                JOIN clients c ON v.client_id = c.id
                LEFT JOIN clubs cl ON c.club_id = cl.id
                ${cw}
                UNION ALL
                SELECT 'payment', p.id, p.payment_date, NULL,
                       c.id, c.full_name, cl.name, p.amount, p.description
                FROM payments p
                JOIN clients c ON p.client_id = c.id
                LEFT JOIN clubs cl ON c.club_id = cl.id
                ${cw}
            )
            ORDER BY date DESC, time DESC LIMIT 12
        `, clubId ? [clubId, clubId] : []);

        const expiring = await database.getExpiringMemberships(clubId);

        return {
            clients,
            visits: { today: visits.today, yesterday: visits.yesterday },
            revenue: { this_month: revenue.this_month, prev_month: revenue.prev_month, payments_this_month: revenue.payments_this_month },
            revenue_by_month: revenueByMonth,
            visits_by_day: visitsByDay,
            clients_by_club: clientsByClub,
            payment_methods: paymentMethods,
            activity,
            expiring,
            expiring_count: expiring.length
        };
    },

    getExpiringMemberships: (clubId = null) => {
        let sql = `
            SELECT m.id, m.client_id, m.type, m.start_date, m.end_date, m.price, m.status,
                   c.full_name, c.phone, c.email, cl.name AS club_name,
                   CAST(julianday(m.end_date) - julianday(DATE('now', 'localtime')) AS INTEGER) AS days_left
            FROM memberships m
            JOIN clients c ON m.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            WHERE m.status = 'active'
              AND c.status != 'frozen'
              AND m.end_date BETWEEN DATE('now', 'localtime') AND DATE('now', 'localtime', '+7 days')
        `;
        const params = [];
        if (clubId) {
            sql += ` AND c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY m.end_date`;
        return all(sql, params);
    }
};

database.MEMBERSHIP_MONTHS = MEMBERSHIP_MONTHS;
database.MEMBERSHIP_PRICES = MEMBERSHIP_PRICES;

module.exports = database;
