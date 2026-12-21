let currentUser = null;
let clubsCache = [];
let clientsCache = [];
let activeView = 'dashboard';
let lastDashboard = null;
let lastPortal = null;
let portalPendingPromo = '';
let scheduleClubId = null;

const DAY_NAMES = ['', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DAY_SHORT = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MEMBERSHIP_LABELS = { monthly: 'Месячный', quarterly: 'Квартальный', yearly: 'Годовой' };
const MEMBERSHIP_PRICES = { monthly: 5000, quarterly: 13500, yearly: 48000 };
const MEMBERSHIP_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const PAYMENT_LABELS = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод', sbp: 'СБП' };
const STATUS_LABELS = { active: 'Активен', frozen: 'Заморожен', expired: 'Истёк', inactive: 'Неактивен', replaced: 'Заменён' };
const ROLE_LABELS = { admin: 'Администратор сети', manager: 'Менеджер клуба', client: 'Клиент' };

const VIEW_META = {
    dashboard: ['Дашборд', 'Ключевые показатели и динамика'],
    'client-portal': ['Личный кабинет', 'Ваш абонемент и посещения'],
    trainers: ['Тренеры', 'Персональные тренировки и запись'],
    clubs: ['Клубы', 'Клубы сети и расписание групповых тренировок'],
    clients: ['Клиенты', 'База клиентов, абонементы и статусы'],
    payments: ['Платежи', 'История оплат по клиентам'],
    visits: ['Посещения', 'Журнал визитов в клубы'],
    schedule: ['Расписание', 'Групповые тренировки по дням недели'],
    users: ['Сотрудники', 'Учётные записи и права доступа']
};

document.addEventListener('DOMContentLoaded', () => {
    setupEventListeners();
    checkAuth();
    window.addEventListener('resize', debounce(() => {
        if (activeView === 'dashboard' && lastDashboard) renderDashboardCharts(lastDashboard);
        else if (activeView === 'client-portal' && lastPortal) renderPortalCharts(lastPortal);
    }, 200));
});

// ==================== УТИЛИТЫ ====================

function debounce(fn, ms) {
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function toDateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayStr() {
    return toDateStr(new Date());
}

function parseDate(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, m - 1, d);
}

function addDays(dateStr, days) {
    const d = parseDate(dateStr);
    d.setDate(d.getDate() + days);
    return toDateStr(d);
}

function addMonths(dateStr, months) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    const target = new Date(y, m - 1 + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d, lastDay));
    return toDateStr(target);
}

function daysBetween(fromStr, toStr) {
    const a = parseDate(fromStr);
    const b = parseDate(toStr);
    return Math.round((b - a) / 86400000);
}

function fmtDate(s) {
    if (!s) return '—';
    const [y, m, d] = String(s).slice(0, 10).split('-');
    return `${d}.${m}.${y}`;
}

function fmtMoney(n) {
    return `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₽`;
}

function fmtCompact(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) >= 1000000) return (v / 1000000).toFixed(v % 1000000 ? 1 : 0).replace('.', ',') + ' млн';
    if (Math.abs(v) >= 1000) return (v / 1000).toFixed(v % 1000 ? 1 : 0).replace('.', ',') + ' тыс';
    return String(v);
}

function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
}

function statusLabel(status) {
    return STATUS_LABELS[status] || status;
}

function statusClass(status) {
    if (status === 'active') return 'badge badge-green';
    if (status === 'frozen') return 'badge badge-frozen';
    if (status === 'expired') return 'badge badge-danger';
    return 'badge badge-muted';
}

function showNotification(message, type = 'info') {
    document.querySelectorAll('.notification').forEach(el => el.remove());
    const el = document.createElement('div');
    el.className = `notification notification-${type}`;
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

async function api(url, options = {}) {
    const opts = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
    if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* пустой ответ */ }
    if (res.status === 401 && !url.includes('/api/login')) {
        currentUser = null;
        showAuthScreen();
        throw new Error('Сессия истекла, войдите заново');
    }
    if (!res.ok) throw new Error((data && data.error) || 'Ошибка запроса');
    return data;
}

function isAdmin() {
    return currentUser && currentUser.role === 'admin';
}

function isClient() {
    return currentUser && currentUser.role === 'client';
}

function getSelectedClubId() {
    if (!isAdmin()) return currentUser ? currentUser.club_id : null;
    const val = document.getElementById('clubFilter').value;
    return val ? Number(val) : null;
}

function clubQuery() {
    const id = getSelectedClubId();
    return id ? `?club_id=${id}` : '';
}

function currentClubName() {
    const id = getSelectedClubId();
    const club = clubsCache.find(c => c.id === Number(id));
    return club ? club.name : null;
}

// ==================== АВТОРИЗАЦИЯ ====================

function setupEventListeners() {
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('loginUsername').value.trim();
        const password = document.getElementById('loginPassword').value;
        try {
            const data = await api('/api/login', { method: 'POST', body: { username, password } });
            currentUser = data.user;
            await enterApp();
            showNotification('Вход выполнен', 'success');
        } catch (err) {
            showNotification(err.message || 'Ошибка соединения с сервером', 'error');
        }
    });

    // === Переключение между входом и регистрацией ===
    const showRegisterBtn = document.getElementById('showRegisterBtn');
    if (showRegisterBtn) {
        showRegisterBtn.addEventListener('click', async () => {
            document.getElementById('loginForm').style.display = 'none';
            document.getElementById('registerBlock').style.display = 'block';
            try {
                const clubs = await fetch('/api/public/clubs').then(r => r.json());
                const sel = document.getElementById('regClub');
                sel.innerHTML = '<option value="">Выберите клуб</option>' +
                    clubs.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
            } catch (err) {
                showNotification('Не удалось загрузить список клубов', 'error');
            }
        });
    }

    const backToLoginBtn = document.getElementById('backToLoginBtn');
    if (backToLoginBtn) {
        backToLoginBtn.addEventListener('click', () => {
            document.getElementById('registerBlock').style.display = 'none';
            document.getElementById('loginForm').style.display = '';
        });
    }

    // === Обработка формы регистрации ===
    const registerForm = document.getElementById('registerForm');
    if (registerForm) {
       const registerForm = document.getElementById('registerForm');
if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const password = document.getElementById('regPassword').value;
        const passwordConfirm = document.getElementById('regPasswordConfirm').value;

        if (password !== passwordConfirm) {
            showNotification('Пароли не совпадают', 'error');
            return;
        }

        const body = {
    club_id: Number(document.getElementById('regClub').value),
    full_name: document.getElementById('regName').value.trim(),
    phone: document.getElementById('regPhone').value.trim(),
    email: document.getElementById('regEmail').value.trim(),
    username: document.getElementById('regUsername').value.trim(),
    password: password,
    confirm_password: passwordConfirm,
    membership_type: document.getElementById('regType').value
};
        if (!body.club_id) { showNotification('Выберите клуб', 'error'); return; }
        try {
            await api('/api/register', { method: 'POST', body });
            showNotification('Регистрация успешна! Войдите в систему', 'success');
            document.getElementById('registerBlock').style.display = 'none';
            document.getElementById('loginForm').style.display = '';
            document.getElementById('registerForm').reset();
        } catch (err) {
            showNotification(err.message || 'Ошибка регистрации', 'error');
        }
    });
}
    }

    // === Кнопки личного кабинета клиента ===
    const portalCheckinBtn = document.getElementById('portalCheckinBtn');
    if (portalCheckinBtn) {
        portalCheckinBtn.addEventListener('click', async () => {
            try {
                const result = await api('/api/me/checkin', { method: 'POST' });
                showNotification(result.message || 'Визит отмечен, хорошей тренировки! 💪', 'success');
                await loadClientPortal();
            } catch (err) {
                showNotification(err.message, 'error');
            }
        });
    }

    const portalPayBtn = document.getElementById('portalPayBtn');
    if (portalPayBtn) {
        portalPayBtn.addEventListener('click', openPortalPayment);
    }

    const portalFreezeBtn = document.getElementById('portalFreezeBtn');
    if (portalFreezeBtn) {
        portalFreezeBtn.addEventListener('click', handlePortalFreezeButton);
    }

    const portalNotificationsBtn = document.getElementById('portalNotificationsBtn');
    if (portalNotificationsBtn) {
        portalNotificationsBtn.addEventListener('click', async () => {
            await switchView('client-portal');
            const el = document.getElementById('portalNotifications');
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
    }

    const portalReadAllBtn = document.getElementById('portalReadAllBtn');
    if (portalReadAllBtn) {
        portalReadAllBtn.addEventListener('click', markAllPortalNotificationsRead);
    }

    document.getElementById('searchInput').addEventListener('input', debounce(renderClientsTable, 200));
    document.getElementById('statusFilter').addEventListener('change', renderClientsTable);
    document.getElementById('clubFilter').addEventListener('change', () => {
        loadClubs().then(() => switchView(activeView, true));
    });
    document.getElementById('scheduleClub').addEventListener('change', (e) => {
        scheduleClubId = Number(e.target.value) || null;
        loadSchedule();
    });

    document.getElementById('userForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/users', {
                method: 'POST',
                body: {
                    username: document.getElementById('newUsername').value.trim(),
                    password: document.getElementById('newPassword').value,
                    role: document.getElementById('newRole').value,
                    club_id: Number(document.getElementById('newUserClub').value) || null
                }
            });
            showNotification('Сотрудник добавлен', 'success');
            e.target.reset();
            toggleUserClubSelect();
            loadUsers();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
    document.getElementById('newRole').addEventListener('change', toggleUserClubSelect);

    document.getElementById('modal').addEventListener('click', (e) => {
        if (e.target.id === 'modal') closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closeModal(); hideTip(); }
    });
}

function toggleUserClubSelect() {
    const role = document.getElementById('newRole').value;
    const sel = document.getElementById('newUserClub');
    sel.disabled = role === 'admin';
    if (role === 'admin') sel.value = '';
}

async function checkAuth() {
    try {
        const res = await fetch('/api/current-user');
        if (res.ok) {
            currentUser = await res.json();
            await enterApp();
        } else {
            showAuthScreen();
        }
    } catch {
        showAuthScreen();
    }
}

function showAuthScreen() {
    document.getElementById('authScreen').style.display = 'flex';
    document.getElementById('appShell').style.display = 'none';
}

async function enterApp() {
    document.getElementById('authScreen').style.display = 'none';
    document.getElementById('appShell').style.display = 'flex';

    document.getElementById('userName').textContent = currentUser.username;
    document.getElementById('userRole').textContent = ROLE_LABELS[currentUser.role] || currentUser.role;
    document.getElementById('userAvatar').textContent = (currentUser.username || '?').slice(0, 1).toUpperCase();

    // Управление видимостью пунктов меню по ролям
    document.querySelectorAll('.admin-only').forEach(el => {
        el.style.display = isAdmin() ? '' : 'none';
    });
    document.querySelectorAll('.staff-only').forEach(el => {
        el.style.display = isClient() ? 'none' : '';
    });
    document.querySelectorAll('.client-only').forEach(el => {
        el.style.display = isClient() ? '' : 'none';
    });

    await loadClubs();

    // Клиент сразу попадает в личный кабинет, staff — на дашборд
    if (isClient()) {
        switchView('client-portal');
    } else {
        switchView('dashboard');
    }
}

async function logout() {
    try {
        await fetch('/api/logout', { method: 'POST' });
    } catch { /* игнорируем */ }
    currentUser = null;
    lastDashboard = null;
    lastPortal = null;
    showAuthScreen();
    showNotification('Вы вышли из системы', 'info');
}

// ==================== НАВИГАЦИЯ ====================

async function switchView(view, force = false) {
    if (!VIEW_META[view]) view = 'dashboard';
    if (view === 'users' && !isAdmin()) view = 'dashboard';
    // client-portal доступен только клиенту
    if (view === 'client-portal' && !isClient()) view = 'dashboard';
    // Кабинет перезагружаем при каждом входе: визиты, брони и оплаты могли измениться
    if (!force && view !== 'client-portal' && view === activeView && document.querySelector(`#view-${view}`).classList.contains('loaded')) return;

    activeView = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    document.getElementById(`view-${view}`).classList.add('active');

    const [title, subtitle] = VIEW_META[view];
    document.getElementById('viewTitle').textContent = title;
    document.getElementById('viewSubtitle').textContent = subtitle;

    const filter = document.getElementById('clubFilter');
    filter.style.display = isAdmin() ? '' : 'none';

    try {
        if (view === 'client-portal') await loadClientPortal();
        else if (view === 'trainers') await loadTrainers();
        else if (view === 'dashboard') await loadDashboard();
        else if (view === 'clubs') await loadClubsView();
        else if (view === 'clients') await loadClients();
        else if (view === 'payments') await loadPayments();
        else if (view === 'visits') await loadVisits();
        else if (view === 'schedule') await initScheduleView();
        else if (view === 'users') await loadUsers();
        document.getElementById(`view-${view}`).classList.add('loaded');
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function refreshCurrentView() {
    document.getElementById(`view-${activeView}`).classList.remove('loaded');
    await switchView(activeView, true);
}

// ==================== КЛУБЫ (кэш) ====================

async function loadClubs() {
    // Клиенту недоступен staff-эндпоинт /api/clubs — для него есть публичный список
    clubsCache = await api(isClient() ? '/api/public/clubs' : '/api/clubs');

    const filter = document.getElementById('clubFilter');
    const currentVal = filter.value;
    if (isAdmin()) {
        filter.innerHTML = '<option value="">Все клубы</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
        filter.value = clubsCache.some(c => String(c.id) === currentVal) ? currentVal : '';
    } else {
        filter.innerHTML = '';
    }

    const clientClub = document.getElementById('clientClub');
    if (clientClub) {
        clientClub.innerHTML = '<option value="">Выберите клуб</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }

    const newUserClub = document.getElementById('newUserClub');
    if (newUserClub) {
        newUserClub.innerHTML = '<option value="">Не выбран</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }

    const scheduleClub = document.getElementById('scheduleClub');
    if (scheduleClub) {
        const prev = scheduleClub.value;
        scheduleClub.innerHTML = clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
        if (prev && clubsCache.some(c => String(c.id) === prev)) scheduleClub.value = prev;
    }
}

function renderClubCards() {
    const list = document.getElementById('clubsList');
    if (!clubsCache.length) {
        list.innerHTML = '<p class="muted">Клубы не найдены</p>';
        return;
    }
    list.innerHTML = clubsCache.map(c => `
        <div class="club-card" onclick="openClubDetails(${c.id})">
            <div class="club-card-head">
                <h3>${escapeHtml(c.name)}</h3>
                ${isAdmin() ? `<button class="icon-btn" title="Редактировать клуб" onclick="event.stopPropagation(); openClubForm(${c.id})">
                    <svg viewBox="0 0 24 24"><path d="M4 20h4l10.5-10.5-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
                </button>` : ''}
            </div>
            <div class="club-meta">${escapeHtml(c.address || 'Адрес не указан')}</div>
            <div class="club-meta">${escapeHtml(c.phone || '')}${c.email ? ' · ' + escapeHtml(c.email) : ''}</div>
            <div class="club-hours">${escapeHtml(c.working_hours || 'Часы работы не указаны')}</div>
            <div class="club-stats">
                <span class="badge">${c.clients_count || 0} ${plural(c.clients_count || 0, 'клиент', 'клиента', 'клиентов')}</span>
                <span class="badge badge-green">${c.active_clients || 0} активных</span>
            </div>
        </div>
    `).join('');
}

async function loadClubsView() {
    await loadClubs();
    renderClubCards();
}

async function openClubDetails(id) {
    try {
        const [club, schedule] = await Promise.all([
            api(`/api/clubs/${id}`),
            api(`/api/clubs/${id}/schedule`)
        ]);
        const byDay = {};
        for (let d = 1; d <= 7; d++) byDay[d] = [];
        (schedule || []).forEach(item => { if (byDay[item.day_of_week]) byDay[item.day_of_week].push(item); });

        const scheduleHtml = [1, 2, 3, 4, 5, 6, 7].map(day => {
            const items = byDay[day];
            const body = items.length
                ? items.map(i => `
                    <div class="schedule-item">
                        <div class="time">${i.start_time}–${i.end_time}</div>
                        <div class="title">${escapeHtml(i.title)}</div>
                        <div class="trainer">${escapeHtml(i.trainer || '')}${i.room ? ' · ' + escapeHtml(i.room) : ''}</div>
                    </div>`).join('')
                : '<div class="schedule-empty">Нет занятий</div>';
            return `<div class="schedule-day"><h4>${DAY_NAMES[day]}</h4>${body}</div>`;
        }).join('');

        openModal(`
            <div class="club-detail-header">
                <h2>${escapeHtml(club.name)}</h2>
                <div class="club-detail-meta">${escapeHtml(club.address || '')}</div>
                <div class="club-detail-meta">${escapeHtml(club.phone || '')}${club.email ? ' · ' + escapeHtml(club.email) : ''}</div>
                <div class="club-detail-meta accent-text">${escapeHtml(club.working_hours || '')}</div>
                <p class="club-detail-desc">${escapeHtml(club.description || '')}</p>
                <div class="club-stats">
                    <span class="badge">${club.clients_count || 0} клиентов</span>
                    <span class="badge badge-green">${club.active_clients || 0} активных</span>
                </div>
                <div class="modal-actions">
                    <button class="btn btn-primary btn-sm" onclick="closeModal(); openScheduleForClub(${club.id})">Расписание клуба</button>
                    ${isAdmin() ? `<button class="btn btn-ghost btn-sm" onclick="openClubForm(${club.id})">Редактировать</button>
                    <button class="btn btn-danger btn-sm" onclick="deleteClub(${club.id})">Закрыть клуб</button>` : ''}
                </div>
            </div>
            <div class="schedule-title">Расписание групповых тренировок на неделю</div>
            <div class="schedule-week">${scheduleHtml}</div>
        `, { wide: true });
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openClubForm(id = null) {
    const club = id ? clubsCache.find(c => c.id === id) : null;
    openModal(`
        <h2>${club ? 'Редактировать клуб' : 'Новый клуб'}</h2>
        <form id="clubForm" class="modal-form">
            <div class="form-group">
                <label for="clubName">Название *</label>
                <input type="text" id="clubName" required value="${club ? escapeHtml(club.name) : ''}">
            </div>
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="clubAddress">Адрес</label>
                    <input type="text" id="clubAddress" value="${club ? escapeHtml(club.address || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubPhone">Телефон</label>
                    <input type="tel" id="clubPhone" value="${club ? escapeHtml(club.phone || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubEmail">Email</label>
                    <input type="email" id="clubEmail" value="${club ? escapeHtml(club.email || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubHours">Часы работы</label>
                    <input type="text" id="clubHours" value="${club ? escapeHtml(club.working_hours || '') : 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00'}">
                </div>
            </div>
            <div class="form-group">
                <label for="clubDescription">Описание</label>
                <textarea id="clubDescription" rows="2">${club ? escapeHtml(club.description || '') : ''}</textarea>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${club ? 'Сохранить' : 'Создать клуб'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('clubForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            name: document.getElementById('clubName').value.trim(),
            address: document.getElementById('clubAddress').value.trim(),
            phone: document.getElementById('clubPhone').value.trim(),
            email: document.getElementById('clubEmail').value.trim(),
            working_hours: document.getElementById('clubHours').value.trim(),
            description: document.getElementById('clubDescription').value.trim()
        };
        try {
            if (club) await api(`/api/clubs/${club.id}`, { method: 'PUT', body });
            else await api('/api/clubs', { method: 'POST', body });
            showNotification(club ? 'Клуб обновлён' : 'Клуб создан', 'success');
            closeModal();
            await loadClubs();
            refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClub(id) {
    if (!confirm('Закрыть клуб? Он перестанет отображаться в списке (если в нём нет активных клиентов).')) return;
    try {
        await api(`/api/clubs/${id}`, { method: 'DELETE' });
        showNotification('Клуб закрыт', 'success');
        closeModal();
        await loadClubs();
        refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openScheduleForClub(clubId) {
    scheduleClubId = clubId;
    switchView('schedule');
}

// ==================== ДАШБОРД ====================

async function loadDashboard() {
    const data = await api('/api/dashboard' + clubQuery());
    lastDashboard = data;
    renderKpis(data);
    renderDashboardCharts(data);
    renderReminders(data.expiring);
    renderActivity(data.activity);
}

function renderKpis(d) {
    const visitDelta = d.visits.today - d.visits.yesterday;
    const visitDeltaHtml = visitDelta === 0
        ? '<span class="kpi-delta flat">= столько же, что вчера</span>'
        : `<span class="kpi-delta ${visitDelta > 0 ? 'up' : 'down'}">${visitDelta > 0 ? '↑' : '↓'} ${visitDelta > 0 ? '+' : '−'}${Math.abs(visitDelta)} к вчера</span>`;

    let revDeltaHtml = '<span class="kpi-delta flat">нет данных за прошлый месяц</span>';
    if (d.revenue.prev_month > 0) {
        const pct = Math.round((d.revenue.this_month - d.revenue.prev_month) / d.revenue.prev_month * 100);
        if (pct === 0) revDeltaHtml = '<span class="kpi-delta flat">= на уровне прошлого месяца</span>';
        else revDeltaHtml = `<span class="kpi-delta ${pct > 0 ? 'up' : 'down'}">${pct > 0 ? '↑' : '↓'} ${pct > 0 ? '+' : '−'}${Math.abs(pct)}% к прошлому месяцу</span>`;
    } else if (d.revenue.this_month > 0) {
        revDeltaHtml = `<span class="kpi-delta flat">${d.revenue.payments_this_month} ${plural(d.revenue.payments_this_month, 'платёж', 'платежа', 'платежей')} за месяц</span>`;
    }

    const c = d.clients;
    const expiringText = d.expiring_count > 0
        ? `<span class="kpi-delta warn">${d.expiring_count} ${plural(d.expiring_count, 'клиент требует', 'клиента требуют', 'клиентов требуют')} продления</span>`
        : '<span class="kpi-delta flat">всё под контролем</span>';

    document.getElementById('kpiGrid').innerHTML = `
        <div class="kpi-card">
            <div class="kpi-label">Клиентов всего</div>
            <div class="kpi-value">${c.total_clients}</div>
            <span class="kpi-delta flat">+${c.new_this_month} за этот месяц</span>
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Активные абонементы</div>
            <div class="kpi-value">${c.active_clients}</div>
            <span class="kpi-delta flat">${c.expired_clients} истекли · ${c.frozen_clients} заморожены</span>
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Посещений сегодня</div>
            <div class="kpi-value">${d.visits.today}</div>
            ${visitDeltaHtml}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Доход за месяц</div>
            <div class="kpi-value">${fmtMoney(d.revenue.this_month)}</div>
            ${revDeltaHtml}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Истекают за 7 дней</div>
            <div class="kpi-value">${d.expiring_count}</div>
            ${expiringText}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Клубов в сети</div>
            <div class="kpi-value">${d.clients_by_club.length}</div>
            <span class="kpi-delta flat">${getSelectedClubId() ? 'фильтр по клубу' : 'все клубы'}</span>
        </div>
    `;
}

function renderDashboardCharts(d) {
    renderColumnChart(document.getElementById('chartRevenue'), {
        data: d.revenue_by_month,
        labelKey: 'month',
        valueKey: 'revenue',
        formatLabel: (m) => MONTHS_SHORT[Number(String(m).split('-')[1]) - 1],
        formatValue: fmtMoney,
        formatTick: fmtCompact,
        tooltipTitle: (m) => {
            const [y, mo] = String(m).split('-');
            return `${MONTHS_SHORT[Number(mo) - 1]} ${y}`;
        }
    });

    renderColumnChart(document.getElementById('chartVisits'), {
        data: d.visits_by_day,
        labelKey: 'date',
        valueKey: 'count',
        formatLabel: (s) => { const [, m, dd] = String(s).split('-'); return `${Number(dd)}.${m}`; },
        formatValue: (v) => `${v} ${plural(v, 'визит', 'визита', 'визитов')}`,
        formatTick: (v) => String(v),
        tooltipTitle: (s) => fmtDate(s)
    });

    renderHBarChart(document.getElementById('chartClubs'), d.clients_by_club.map(c => ({
        label: c.name,
        value: c.clients_count,
        sub: `${c.active_count} активных`
    })), {
        formatValue: (v) => `${v} ${plural(v, 'клиент', 'клиента', 'клиентов')}`
    });

    const methodColors = { cash: 'var(--series-1)', card: 'var(--series-2)', transfer: 'var(--series-3)', sbp: 'var(--series-4)' };
    renderSegmentedBar(document.getElementById('chartMethods'),
        d.payment_methods.map(m => ({
            key: m.method,
            label: PAYMENT_LABELS[m.method] || m.method,
            value: Number(m.total),
            count: m.count,
            color: methodColors[m.method] || 'var(--text-muted)'
        })),
        { formatValue: fmtMoney, emptyText: 'За этот месяц платежей ещё нет' });
}

function renderReminders(reminders) {
    const list = document.getElementById('remindersList');
    if (!reminders || !reminders.length) {
        list.innerHTML = '<div class="empty-state">Нет абонементов, истекающих в ближайшие 7 дней</div>';
        return;
    }
    list.innerHTML = reminders.map(r => {
        const days = Number(r.days_left);
        const when = days <= 0 ? 'сегодня' : days === 1 ? 'завтра' : `через ${days} ${plural(days, 'день', 'дня', 'дней')}`;
        return `
        <div class="reminder-item">
            <div>
                <strong class="link" onclick="openClientCard(${r.client_id})">${escapeHtml(r.full_name)}</strong>
                <div class="reminder-sub">${escapeHtml(r.club_name || '—')} · ${escapeHtml(r.phone)} · ${escapeHtml(MEMBERSHIP_LABELS[r.type] || r.type)}</div>
            </div>
            <div class="reminder-right">
                <span class="reminder-when">до ${fmtDate(r.end_date)} · ${when}</span>
                <button class="btn btn-primary btn-sm" onclick="openRenew(${r.client_id}, '${escapeHtml(r.full_name)}', '${r.end_date}', '${r.type}')">Продлить</button>
            </div>
        </div>`;
    }).join('');
}

function renderActivity(items) {
    const list = document.getElementById('activityList');
    if (!items || !items.length) {
        list.innerHTML = '<div class="empty-state">Пока нет событий</div>';
        return;
    }
    list.innerHTML = items.map(a => {
        const isVisit = a.type === 'visit';
        const time = a.time ? ` в ${String(a.time).slice(0, 5)}` : '';
        const main = isVisit
            ? `Визит${time}`
            : `Платёж ${fmtMoney(a.amount)}${a.description ? ' · ' + escapeHtml(a.description) : ''}`;
        return `
        <div class="activity-item" onclick="openClientCard(${a.client_id})">
            <span class="activity-dot ${isVisit ? 'visit' : 'payment'}"></span>
            <div class="activity-body">
                <strong>${escapeHtml(a.full_name)}</strong>
                <span class="activity-sub">${main}${a.club_name ? ' · ' + escapeHtml(a.club_name) : ''}</span>
            </div>
            <span class="activity-date">${fmtDate(a.date)}</span>
        </div>`;
    }).join('');
}

// ==================== ЛИЧНЫЙ КАБИНЕТ КЛИЕНТА ====================

function portalMonthKeys() {
    const keys = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return keys;
}

function renderPortalHero(data) {
    const client = data.client || {};
    const summary = data.summary || {};
    const membership = data.current_membership || {};
    const end = client.membership_end_date || membership.end_date || null;
    const start = membership.start_date || client.start_date || null;
    const left = summary.days_left !== null && summary.days_left !== undefined
        ? Number(summary.days_left)
        : (end ? daysBetween(todayStr(), end) : null);
    const progress = Math.min(100, Math.max(0, Number(summary.membership_progress) || 0));
    const circumference = 2 * Math.PI * 54;
    const offset = circumference * (1 - progress / 100);
    const ringClass = client.status === 'expired' || (left !== null && left < 0)
        ? 'is-expired'
        : client.status === 'frozen'
            ? 'is-frozen'
            : left !== null && left <= 7 ? 'is-warning' : '';
    const centerValue = left === null ? '—' : left === 0 ? '0' : String(Math.abs(left));
    const centerLabel = left === null
        ? 'срок не задан'
        : left < 0
            ? `${plural(Math.abs(left), 'день', 'дня', 'дней')} просрочки`
            : left === 0 ? 'истекает сегодня' : `${plural(left, 'день', 'дня', 'дней')} осталось`;
    const firstName = String(client.full_name || '').trim().split(' ').filter(Boolean)[0] || 'спортсмен';
    const goal = Number(summary.weekly_goal) || 3;
    const weekVisits = Number(summary.visits_this_week) || 0;
    const goalPercent = Math.min(100, Math.round((weekVisits / goal) * 100));
    const streak = Number(summary.streak) || 0;
    let alert = '';
    if (client.status === 'frozen') alert = '<div class="portal-alert is-frozen">Абонемент заморожен. Разморозить его можно кнопкой ниже или в блоке заморозки.</div>';
    else if (left !== null && left < 0) alert = '<div class="portal-alert is-danger">Срок абонемента истёк. Оплатите продление, чтобы снова отмечать визиты и записываться к тренерам.</div>';
    else if (left !== null && left <= 7) alert = `<div class="portal-alert is-warning">Абонемент скоро закончится: осталось ${left} ${plural(left, 'день', 'дня', 'дней')}. Продление начнётся сразу после текущего периода.</div>`;

    document.getElementById('portalHero').innerHTML = `
        <div class="panel portal-hero">
            <div class="portal-ring-wrap" aria-label="${escapeHtml(centerLabel)}">
                <svg class="portal-ring" width="160" height="160" viewBox="0 0 140 140" role="img">
                    <circle class="portal-ring-track" cx="70" cy="70" r="54"></circle>
                    <circle class="portal-ring-progress ${ringClass}" cx="70" cy="70" r="54" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"></circle>
                </svg>
                <div class="portal-ring-center"><strong>${centerValue}</strong><span>${escapeHtml(centerLabel)}</span></div>
            </div>
            <div class="portal-hero-main">
                <div class="portal-badges">
                    <span class="${statusClass(client.status)}">${escapeHtml(statusLabel(client.status))}</span>
                    <span class="club-tag">${escapeHtml(client.club_name || 'Клуб не указан')}</span>
                </div>
                <h2>Привет, ${escapeHtml(firstName)}!</h2>
                <p class="muted">Ваш абонемент, тренировки и оплаты — в одном месте.</p>
                <div class="portal-info-grid">
                    <div><span>Тариф</span><strong>${escapeHtml(MEMBERSHIP_LABELS[client.membership_type] || client.membership_type || '—')}</strong></div>
                    <div><span>Период</span><strong>${start ? fmtDate(start) : '—'} — ${end ? fmtDate(end) : '—'}</strong></div>
                    <div><span>Стоимость тарифа</span><strong>${fmtMoney(membership.price || client.price)}</strong></div>
                    <div><span>Последний визит</span><strong>${summary.last_visit ? fmtDate(summary.last_visit) : 'ещё не было'}</strong></div>
                </div>
                ${alert}
            </div>
            <div class="portal-goal">
                <div class="portal-goal-head"><span>Цель недели</span><strong>${weekVisits} / ${goal}</strong></div>
                <div class="portal-progress"><div style="width:${goalPercent}%"></div></div>
                <p class="muted">${weekVisits >= goal ? 'Цель выполнена. Так держать!' : `Осталось ${goal - weekVisits} ${plural(goal - weekVisits, 'тренировка', 'тренировки', 'тренировок')} до цели.`}</p>
                <div class="portal-goal-meta">
                    <div><span>Серия</span><strong>${streak} ${plural(streak, 'день', 'дня', 'дней')}</strong></div>
                    <div><span>За 30 дней</span><strong>${summary.visits_30d || 0} ${plural(summary.visits_30d || 0, 'визит', 'визита', 'визитов')}</strong></div>
                </div>
            </div>
        </div>`;
}

function renderPortalKpis(data) {
    const summary = data.summary || {};
    document.getElementById('portalKpiGrid').innerHTML = `
        <div class="kpi-card"><div class="kpi-label">Посещений всего</div><div class="kpi-value">${summary.visits_total || 0}</div><span class="kpi-delta flat">${summary.visits_7d || 0} за последние 7 дней</span></div>
        <div class="kpi-card"><div class="kpi-label">Оплачено всего</div><div class="kpi-value">${fmtMoney(summary.total_paid)}</div><span class="kpi-delta flat">${fmtMoney(summary.paid_this_month)} в этом месяце</span></div>
        <div class="kpi-card"><div class="kpi-label">Средняя цена визита</div><div class="kpi-value">${summary.avg_cost_per_visit === null || summary.avg_cost_per_visit === undefined ? '—' : fmtMoney(summary.avg_cost_per_visit)}</div><span class="kpi-delta flat">все оплаты / все посещения</span></div>
        <div class="kpi-card"><div class="kpi-label">Платежей</div><div class="kpi-value">${summary.payments_count || 0}</div><span class="kpi-delta flat">история ниже на странице</span></div>`;
}

function renderPortalCharts(data) {
    const summary = data.summary || {};
    const months = portalMonthKeys();
    const visitMap = new Map((summary.visits_by_month || []).map(r => [r.m, Number(r.cnt) || 0]));
    const paymentMap = new Map((summary.payments_by_month || []).map(r => [r.month, Number(r.total) || 0]));
    const monthLabel = m => MONTHS_SHORT[Number(String(m).split('-')[1]) - 1];
    const monthTitle = m => `${monthLabel(m)} ${String(m).split('-')[0]}`;

    renderColumnChart(document.getElementById('chartPortalVisits'), {
        data: months.map(m => ({ month: m, cnt: visitMap.get(m) || 0 })),
        labelKey: 'month', valueKey: 'cnt', formatLabel: monthLabel,
        formatValue: v => `${v} ${plural(v, 'визит', 'визита', 'визитов')}`,
        formatTick: v => String(v), tooltipTitle: monthTitle
    });
    renderColumnChart(document.getElementById('chartPortalPayments'), {
        data: months.map(m => ({ month: m, total: paymentMap.get(m) || 0 })),
        labelKey: 'month', valueKey: 'total', formatLabel: monthLabel,
        formatValue: fmtMoney, formatTick: fmtCompact, tooltipTitle: monthTitle
    });

    const weekdayMap = new Map((summary.visits_by_weekday || []).map(r => [Number(r.wd), Number(r.cnt) || 0]));
    renderColumnChart(document.getElementById('chartPortalWeekday'), {
        data: [1, 2, 3, 4, 5, 6, 0].map(wd => ({ day: DAY_NAMES[wd === 0 ? 7 : wd], cnt: weekdayMap.get(wd) || 0 })),
        labelKey: 'day', valueKey: 'cnt', formatLabel: s => ({ 'Понедельник': 'Пн', 'Вторник': 'Вт', 'Среда': 'Ср', 'Четверг': 'Чт', 'Пятница': 'Пт', 'Суббота': 'Сб', 'Воскресенье': 'Вс' }[s] || s),
        formatValue: v => `${v} ${plural(v, 'визит', 'визита', 'визитов')}`,
        formatTick: v => String(v), tooltipTitle: s => s
    });

    const methodColors = { cash: 'var(--series-1)', card: 'var(--series-2)', transfer: 'var(--series-3)', sbp: 'var(--series-4)' };
    renderSegmentedBar(document.getElementById('chartPortalMethods'),
        (summary.payment_methods || []).map(m => ({
            key: m.method,
            label: PAYMENT_LABELS[m.method] || m.method,
            value: Number(m.total) || 0,
            count: Number(m.count) || 0,
            color: methodColors[m.method] || 'var(--text-muted)'
        })),
        { formatValue: fmtMoney, emptyText: 'Платежей пока нет' });
}

function renderPortalHeatmap(summary) {
    const days = summary.heatmap || [];
    const el = document.getElementById('portalHeatmap');
    if (!days.length) { el.innerHTML = '<div class="empty-state">Данных об активности пока нет</div>'; return; }
    const firstWeekday = (parseDate(days[0].date).getDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < firstWeekday; i++) cells.push('<span class="heatmap-cell is-empty"></span>');
    days.forEach(d => {
        const count = Number(d.count) || 0;
        const level = Math.min(3, count);
        cells.push(`<span class="heatmap-cell level-${level}" title="${fmtDate(d.date)}: ${count} ${plural(count, 'тренировка', 'тренировки', 'тренировок')}"></span>`);
    });
    el.innerHTML = `<div class="heatmap">${cells.join('')}</div><div class="heatmap-legend"><span>Меньше</span><span class="heatmap-cell level-0"></span><span class="heatmap-cell level-1"></span><span class="heatmap-cell level-2"></span><span class="heatmap-cell level-3"></span><span>Больше</span></div>`;
}

function renderPortalAchievements(data) {
    const summary = data.summary || {};
    const visits = Number(summary.visits_total) || 0;
    const streak = Number(summary.streak) || 0;
    const goal = Number(summary.weekly_goal) || 3;
    const items = [
        { icon: '🏁', title: 'Первая тренировка', current: visits, target: 1 },
        { icon: '💪', title: '10 тренировок', current: visits, target: 10 },
        { icon: '🏋️', title: '25 тренировок', current: visits, target: 25 },
        { icon: '🏆', title: '50 тренировок', current: visits, target: 50 },
        { icon: '🔥', title: 'Серия 3 дня', current: streak, target: 3 },
        { icon: '📅', title: 'Цель недели', current: Number(summary.visits_this_week) || 0, target: goal },
        { icon: '💳', title: 'Первый платёж', current: Number(summary.payments_count) || 0, target: 1 },
        { icon: '👑', title: 'Годовой абонемент', current: (data.memberships || []).some(m => m.type === 'yearly') ? 1 : 0, target: 1 }
    ];
    document.getElementById('portalAchievements').innerHTML = items.map(item => {
        const unlocked = item.current >= item.target;
        return `<div class="achievement ${unlocked ? 'is-unlocked' : 'is-locked'}"><div class="achievement-icon">${item.icon}</div><div><strong>${escapeHtml(item.title)}</strong><p>${unlocked ? 'Открыто' : `${Math.min(item.current, item.target)} / ${item.target}`}</p></div></div>`;
    }).join('');
}

function renderPortalBookings(bookings) {
    const upcoming = (bookings || [])
        .filter(b => String(b.booking_date || '') >= todayStr())
        .sort((a, b) => `${a.booking_date}${a.start_time || ''}`.localeCompare(`${b.booking_date}${b.start_time || ''}`))
        .slice(0, 5);
    document.getElementById('portalBookings').innerHTML = upcoming.length
        ? `<div class="portal-list">${upcoming.map(b => `<div class="portal-list-item"><div><strong>${escapeHtml(b.trainer_emoji || '🏋️')} ${escapeHtml(b.trainer_name || 'Тренер')}</strong><div class="portal-list-sub">${fmtDate(b.booking_date)} · ${String(b.start_time || '').slice(0, 5)}${b.end_time ? `–${String(b.end_time).slice(0, 5)}` : ''}</div></div><span class="badge badge-green">Записан</span></div>`).join('')}</div>`
        : '<div class="empty-state">Ближайших записей нет</div>';
}

function renderPortalMemberships(memberships) {
    const el = document.getElementById('portalMemberships');
    el.innerHTML = memberships && memberships.length
        ? memberships.map(m => {
            const details = [];
            if (m.promo_code) details.push(`промокод ${m.promo_code}`);
            if (Number(m.bonus_spent) > 0) details.push(`списано ${m.bonus_spent} бонусов`);
            if (Number(m.bonus_earned) > 0) details.push(`начислено ${m.bonus_earned} бонусов`);
            return `<div class="membership-item"><span class="membership-dot ${m.status === 'active' ? 'is-active' : ''}"></span><div class="membership-main"><strong>${escapeHtml(MEMBERSHIP_LABELS[m.type] || m.type)}</strong><div class="portal-list-sub">${fmtDate(m.start_date)} — ${fmtDate(m.end_date)} · ${fmtMoney(m.price)}${details.length ? ` · ${escapeHtml(details.join(' · '))}` : ''}</div></div><span class="${statusClass(m.status)}">${escapeHtml(statusLabel(m.status))}</span></div>`;
        }).join('')
        : '<div class="empty-state">Абонементов пока нет</div>';
}

async function copyPortalText(text, successMessage) {
    try {
        await navigator.clipboard.writeText(text);
        showNotification(successMessage, 'success');
    } catch {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
        showNotification(successMessage, 'success');
    }
}

async function renderPortalPass(data) {
    const el = document.getElementById('portalPass');
    if (!el) return;
    const fallbackCode = data.pass && data.pass.code ? data.pass.code : '';
    el.innerHTML = '<div class="empty-state">Генерируем QR-пропуск…</div>';
    try {
        const pass = await api('/api/me/pass');
        el.innerHTML = `
            <div class="portal-pass">
                <img class="portal-pass-qr" src="${pass.qr}" alt="QR-пропуск клиента">
                <div class="portal-pass-info">
                    <span>Код пропуска</span>
                    <strong>${escapeHtml(pass.code)}</strong>
                    <p class="muted">Администратор отсканирует QR или введёт код вручную — визит и бонусы начислятся автоматически.</p>
                    <button type="button" class="btn btn-ghost btn-sm" data-copy-pass>Скопировать код</button>
                </div>
            </div>`;
        const copyBtn = el.querySelector('[data-copy-pass]');
        if (copyBtn) copyBtn.addEventListener('click', () => copyPortalText(pass.code, 'Код пропуска скопирован'));
    } catch (err) {
        el.innerHTML = `<div class="empty-state">Не удалось создать QR-код${fallbackCode ? `: ${escapeHtml(fallbackCode)}` : ''}. ${escapeHtml(err.message)}</div>`;
    }
}

function updatePortalNotificationBadge(count) {
    const badge = document.getElementById('portalNotificationBadge');
    if (!badge) return;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.style.display = count > 0 ? '' : 'none';
}

function renderPortalNotifications(data) {
    const el = document.getElementById('portalNotifications');
    if (!el) return;
    const notifications = data.notifications || [];
    const icons = { payment: '💳', bonus: '⭐', class_booking: '🏋️', freeze: '❄️', expiry: '⏰', welcome: '👋', info: '🔔' };
    updatePortalNotificationBadge(notifications.filter(n => !n.is_read).length);
    el.innerHTML = notifications.length
        ? notifications.map(n => {
            const rawDate = String(n.created_at || '');
            const dateText = rawDate.length >= 16 ? `${fmtDate(rawDate.slice(0, 10))} · ${rawDate.slice(11, 16)}` : '';
            return `<div class="notification-item ${n.is_read ? '' : 'is-unread'}"><span class="notification-icon">${icons[n.type] || icons.info}</span><div class="notification-main"><strong>${escapeHtml(n.title)}</strong><p>${escapeHtml(n.message)}</p>${dateText ? `<span>${escapeHtml(dateText)}</span>` : ''}</div>${n.is_read ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-read-notification="${n.id}">Прочитано</button>`}</div>`;
        }).join('')
        : '<div class="empty-state">Уведомлений пока нет</div>';
    el.querySelectorAll('[data-read-notification]').forEach(btn => {
        btn.addEventListener('click', () => markPortalNotificationRead(Number(btn.dataset.readNotification)));
    });
}

async function markPortalNotificationRead(id) {
    try {
        await api(`/api/me/notifications/${id}/read`, { method: 'POST' });
        if (lastPortal && lastPortal.notifications) {
            const item = lastPortal.notifications.find(n => Number(n.id) === id);
            if (item) item.is_read = 1;
            renderPortalNotifications(lastPortal);
        }
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function markAllPortalNotificationsRead() {
    try {
        await api('/api/me/notifications/read-all', { method: 'POST' });
        if (lastPortal && lastPortal.notifications) {
            lastPortal.notifications.forEach(n => { n.is_read = 1; });
            renderPortalNotifications(lastPortal);
        }
        showNotification('Все уведомления прочитаны', 'success');
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function applyPortalPromo(code) {
    if (lastPortal && lastPortal.client && lastPortal.client.status === 'frozen') {
        showNotification('Сначала разморозьте абонемент, затем можно применить промокод при оплате', 'info');
        return;
    }
    portalPendingPromo = String(code || '').trim().toUpperCase();
    openPortalPayment();
}

function renderPortalBonuses(data) {
    const el = document.getElementById('portalBonuses');
    if (!el) return;
    const summary = data.summary || {};
    const balance = Number(summary.bonus_balance) || 0;
    const promos = data.available_promos || [];
    const transactions = data.bonus_transactions || [];
    el.innerHTML = `
        <div class="bonus-balance"><div><span>Баланс бонусов</span><strong>${balance}</strong></div><p>+10 за первый визит дня и 5% от суммы оплаты абонемента</p></div>
        ${promos.length ? `<div class="promo-list">${promos.map(p => `<div class="promo-item"><div><strong>${escapeHtml(p.code)}</strong><span>${escapeHtml(p.description || `Скидка ${p.discount_percent}%`)}</span></div><button type="button" class="btn btn-primary btn-sm" data-apply-promo="${escapeHtml(p.code)}">Применить</button></div>`).join('')}</div>` : '<div class="empty-state">Доступных промокодов нет</div>'}
        ${transactions.length ? `<div class="bonus-history">${transactions.map(t => `<div><span>${escapeHtml(t.reason)}</span><strong class="${Number(t.points) >= 0 ? 'is-plus' : 'is-minus'}">${Number(t.points) >= 0 ? '+' : ''}${t.points}</strong></div>`).join('')}</div>` : ''}`;
    el.querySelectorAll('[data-apply-promo]').forEach(btn => {
        btn.addEventListener('click', () => applyPortalPromo(btn.dataset.applyPromo));
    });
}

function renderPortalFreezeInfo(data) {
    const el = document.getElementById('portalFreezeInfo');
    if (!el) return;
    const client = data.client || {};
    const summary = data.summary || {};
    const used = Number(summary.freeze_used_days) || 0;
    const left = Number(summary.freeze_days_left) || 0;
    const percent = Math.min(100, Math.round((used / 30) * 100));
    el.innerHTML = `
        <div class="freeze-summary">
            <div class="portal-goal-head"><span>Использовано заморозки</span><strong>${used} / 30 дн.</strong></div>
            <div class="portal-progress"><div style="width:${percent}%"></div></div>
            <p class="muted">${client.status === 'frozen'
                ? `Абонемент заморожен${client.freeze_until ? ` до ${fmtDate(client.freeze_until)}` : ''}. После разморозки срок действия сдвинется на дни заморозки.`
                : left > 0
                    ? `Можно заморозить ещё на ${left} ${plural(left, 'день', 'дня', 'дней')}, например на время отпуска.`
                    : 'Лимит заморозки исчерпан.'}</p>
            <button type="button" class="btn ${client.status === 'frozen' ? 'btn-success' : 'btn-ghost'} btn-sm" data-portal-freeze ${client.status !== 'frozen' && (client.status !== 'active' || left <= 0) ? 'disabled' : ''}>${client.status === 'frozen' ? 'Разморозить сейчас' : 'Заморозить абонемент'}</button>
        </div>`;
    const btn = el.querySelector('[data-portal-freeze]');
    if (btn) btn.addEventListener('click', handlePortalFreezeButton);
}

async function handlePortalFreezeButton() {
    if (!lastPortal) await loadClientPortal();
    if (!lastPortal) return;
    if ((lastPortal.client || {}).status === 'frozen') {
        if (!confirm('Разморозить абонемент сейчас? Срок действия продлится на уже прошедшие дни заморозки.')) return;
        try {
            const result = await api('/api/me/unfreeze', { method: 'POST' });
            showNotification(result.message || 'Абонемент разморожен', 'success');
            await loadClientPortal();
        } catch (err) {
            showNotification(err.message, 'error');
        }
        return;
    }
    openPortalFreeze();
}

function openPortalFreeze() {
    if (!lastPortal) return;
    const summary = lastPortal.summary || {};
    const left = Number(summary.freeze_days_left) || 0;
    if (left <= 0) {
        showNotification('Лимит заморозки исчерпан', 'error');
        return;
    }
    const minDate = addDays(todayStr(), 1);
    const maxDate = addDays(todayStr(), left);
    const defaultDate = addDays(todayStr(), Math.min(7, left));
    openModal(`
        <h2>Заморозка абонемента</h2>
        <p class="muted modal-sub">Доступно ${left} ${plural(left, 'день', 'дня', 'дней')} из 30. После разморозки срок абонемента сдвинется.</p>
        <form id="portalFreezeForm" class="modal-form">
            <div class="freeze-quick">
                ${[7, 14, 30].filter(days => days <= left).map(days => `<button type="button" class="btn btn-ghost btn-sm" data-freeze-days="${days}">На ${days} дн.</button>`).join('')}
            </div>
            <div class="form-group"><label for="portalFreezeUntil">Заморозить до</label><input type="date" id="portalFreezeUntil" min="${minDate}" max="${maxDate}" value="${defaultDate}" required></div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary">Заморозить</button><button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button></div>
        </form>`);
    const input = document.getElementById('portalFreezeUntil');
    document.querySelectorAll('[data-freeze-days]').forEach(btn => {
        btn.addEventListener('click', () => { input.value = addDays(todayStr(), Number(btn.dataset.freezeDays)); });
    });
    document.getElementById('portalFreezeForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const result = await api('/api/me/freeze', { method: 'POST', body: { until: input.value } });
            closeModal();
            showNotification(result.message || 'Абонемент заморожен', 'success');
            await loadClientPortal();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

function renderPortalClasses(data) {
    const el = document.getElementById('portalClasses');
    if (!el) return;
    const classes = data.upcoming_classes || [];
    const client = data.client || {};
    if (!classes.length) {
        el.innerHTML = '<div class="empty-state">В ближайшие 7 дней групповых тренировок в расписании нет</div>';
        return;
    }
    el.innerHTML = classes.map(c => {
        const date = new Date(`${c.booking_date}T00:00:00`);
        const weekday = DAY_NAMES[date.getDay() === 0 ? 7 : date.getDay()];
        const capacity = Number(c.capacity) || 20;
        const booked = Number(c.booked_count) || 0;
        const spots = Number(c.spots_left) || 0;
        const percent = Math.min(100, Math.round((booked / capacity) * 100));
        let button = '';
        if (c.is_booked) {
            button = `<button type="button" class="btn btn-ghost btn-sm" data-cancel-class="${c.booking_id}" ${c.has_started ? 'disabled' : ''}>Отменить запись</button>`;
        } else if (c.has_started) {
            button = '<button type="button" class="btn btn-ghost btn-sm" disabled>Уже началось</button>';
        } else if (spots <= 0) {
            button = '<button type="button" class="btn btn-ghost btn-sm" disabled>Мест нет</button>';
        } else if (client.status !== 'active') {
            button = `<button type="button" class="btn btn-primary btn-sm" disabled title="Нужен активный абонемент">Записаться</button>`;
        } else {
            button = `<button type="button" class="btn btn-primary btn-sm" data-book-class="${c.class_id}" data-booking-date="${c.booking_date}">Записаться</button>`;
        }
        return `<div class="portal-class-card ${c.is_booked ? 'is-booked' : ''}"><div class="portal-class-head"><div><span>${escapeHtml(weekday)} · ${fmtDate(c.booking_date)}</span><strong>${escapeHtml(c.title)}</strong></div>${c.is_booked ? '<span class="badge badge-green">Вы записаны</span>' : ''}</div><p>${String(c.start_time || '').slice(0, 5)}–${String(c.end_time || '').slice(0, 5)}${c.trainer ? ` · ${escapeHtml(c.trainer)}` : ''}${c.room ? ` · ${escapeHtml(c.room)}` : ''}</p><div class="portal-progress"><div style="width:${percent}%"></div></div><div class="portal-class-foot"><span>${spots > 0 ? `Осталось мест: ${spots} из ${capacity}` : `Все ${capacity} мест заняты`}</span>${button}</div></div>`;
    }).join('');
    el.querySelectorAll('[data-book-class]').forEach(btn => {
        btn.addEventListener('click', () => bookPortalClass(Number(btn.dataset.bookClass), btn.dataset.bookingDate));
    });
    el.querySelectorAll('[data-cancel-class]').forEach(btn => {
        btn.addEventListener('click', () => cancelPortalClass(Number(btn.dataset.cancelClass)));
    });
}

async function bookPortalClass(classId, bookingDate) {
    try {
        const result = await api(`/api/me/classes/${classId}/book`, { method: 'POST', body: { booking_date: bookingDate } });
        showNotification(result.message || 'Вы записаны на тренировку', 'success');
        await loadClientPortal();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function cancelPortalClass(bookingId) {
    if (!confirm('Отменить запись на групповую тренировку?')) return;
    try {
        const result = await api(`/api/me/class-bookings/${bookingId}`, { method: 'DELETE' });
        showNotification(result.message || 'Запись отменена', 'success');
        await loadClientPortal();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openPassCheckin() {
    openModal(`
        <h2>Визит по QR-пропуску</h2>
        <p class="muted modal-sub">Отсканируйте QR клиента камерой или введите код пропуска вручную.</p>
        <form id="passCheckinForm" class="modal-form">
            <div class="form-group"><label for="passCodeInput">Код пропуска</label><input type="text" id="passCodeInput" placeholder="FIT-XXXX-XXXX-XXXX" autocomplete="off" required></div>
            <div id="passCamera" class="pass-camera" style="display:none;"><video id="passCameraVideo" playsinline muted></video></div>
            <div id="passCheckinResult"></div>
            <div class="modal-actions"><button type="submit" class="btn btn-success">Отметить визит</button><button type="button" class="btn btn-ghost" id="passCameraBtn">Сканировать камерой</button><button type="button" class="btn btn-ghost" onclick="closeModal()">Закрыть</button></div>
        </form>`);
    const input = document.getElementById('passCodeInput');
    const resultEl = document.getElementById('passCheckinResult');
    input.focus();
    let stream = null;
    let scanTimer = null;
    let detecting = false;
    const stopCamera = () => {
        if (scanTimer) clearInterval(scanTimer);
        scanTimer = null;
        if (stream) stream.getTracks().forEach(track => track.stop());
        stream = null;
    };
    document.getElementById('passCameraBtn').addEventListener('click', async () => {
        if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            showNotification('Этот браузер не поддерживает сканирование QR камерой — введите код вручную', 'info');
            return;
        }
        try {
            const detector = new BarcodeDetector({ formats: ['qr_code'] });
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
            const wrap = document.getElementById('passCamera');
            const video = document.getElementById('passCameraVideo');
            wrap.style.display = '';
            video.srcObject = stream;
            await video.play();
            scanTimer = setInterval(async () => {
                if (!document.getElementById('modal').classList.contains('open')) {
                    stopCamera();
                    return;
                }
                if (detecting) return;
                detecting = true;
                try {
                    const codes = await detector.detect(video);
                    if (codes.length && codes[0].rawValue) {
                        input.value = codes[0].rawValue;
                        stopCamera();
                        wrap.style.display = 'none';
                        document.getElementById('passCheckinForm').requestSubmit();
                    }
                } catch { /* следующий кадр */ }
                detecting = false;
            }, 450);
        } catch (err) {
            stopCamera();
            showNotification(`Не удалось включить камеру: ${err.message}`, 'error');
        }
    });
    document.getElementById('passCheckinForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        stopCamera();
        try {
            const result = await api('/api/visits/pass', { method: 'POST', body: { code: input.value.trim() } });
            resultEl.innerHTML = `<div class="portal-alert is-success"><strong>${escapeHtml(result.client.full_name)}</strong><br>${escapeHtml(result.client.club_name || '')} · абонемент до ${result.client.membership_end_date ? fmtDate(result.client.membership_end_date) : '—'}${result.bonus_earned ? `<br>Начислено бонусов: +${result.bonus_earned}` : ''}</div>`;
            showNotification(result.message, 'success');
            input.value = '';
            input.focus();
            try { await refreshCurrentView(); } catch { /* модалка уже показала результат */ }
        } catch (err) {
            resultEl.innerHTML = `<div class="portal-alert is-danger">${escapeHtml(err.message)}</div>`;
        }
    });
}

async function loadClientPortal() {
    try {
        const [data, bookings] = await Promise.all([
            api('/api/me'),
            api('/api/my-bookings').catch(() => [])
        ]);
        lastPortal = data;
        const client = data.client || {};
        const summary = data.summary || {};

        renderPortalHero(data);
        renderPortalKpis(data);
        renderPortalPass(data);
        renderPortalNotifications(data);
        renderPortalBonuses(data);
        renderPortalFreezeInfo(data);
        renderPortalClasses(data);
        renderPortalCharts(data);
        renderPortalHeatmap(summary);
        renderPortalAchievements(data);
        renderPortalBookings(bookings);
        renderPortalMemberships(data.memberships || []);

        const checkinBtn = document.getElementById('portalCheckinBtn');
        if (checkinBtn) {
            checkinBtn.disabled = client.status !== 'active';
            checkinBtn.title = client.status !== 'active' ? `Абонемент: ${statusLabel(client.status)}` : '';
        }
        const payBtn = document.getElementById('portalPayBtn');
        if (payBtn) {
            payBtn.disabled = client.status === 'frozen';
            payBtn.textContent = client.status === 'expired' ? 'Оплатить и активировать' : 'Оплатить / продлить абонемент';
            payBtn.title = client.status === 'frozen' ? 'Сначала разморозьте абонемент' : '';
        }
        const freezeBtn = document.getElementById('portalFreezeBtn');
        if (freezeBtn) {
            freezeBtn.textContent = client.status === 'frozen' ? 'Разморозить абонемент' : 'Заморозить абонемент';
            freezeBtn.disabled = client.status !== 'active' && client.status !== 'frozen';
            freezeBtn.title = freezeBtn.disabled ? 'Заморозка доступна только для активного абонемента' : '';
        }

        const visits = data.visits || [];
        document.getElementById('portalVisitsBody').innerHTML = visits.length
            ? visits.map(v => `<tr><td>${fmtDate(v.visit_date)}</td><td>${String(v.check_in_time || '').slice(0, 5)}</td><td>${escapeHtml(v.club_name || client.club_name || '—')}</td></tr>`).join('')
            : '<tr><td colspan="3" class="table-empty">Посещений пока нет</td></tr>';

        const payments = data.payments || [];
        document.getElementById('portalPaymentsBody').innerHTML = payments.length
            ? payments.map(p => {
                const details = [];
                if (p.promo_code) details.push(`промокод ${p.promo_code}`);
                if (Number(p.bonus_spent) > 0) details.push(`списано ${p.bonus_spent} бонусов`);
                if (Number(p.bonus_earned) > 0) details.push(`+${p.bonus_earned} бонусов`);
                return `<tr><td>${fmtDate(p.payment_date)}</td><td>${fmtMoney(p.amount)}</td><td>${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method)}</td><td>${escapeHtml(p.description || '—')}${details.length ? `<div class="cell-sub">${escapeHtml(details.join(' · '))}</div>` : ''}</td></tr>`;
            }).join('')
            : '<tr><td colspan="4" class="table-empty">Платежей пока нет</td></tr>';
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function openPortalPayment() {
    if (!lastPortal) await loadClientPortal();
    if (!lastPortal) return;
    const client = lastPortal.client || {};
    const currentEnd = client.membership_end_date || null;
    let selectedType = MEMBERSHIP_MONTHS[client.membership_type] ? client.membership_type : 'quarterly';
    let selectedMethod = 'card';
    const portalSummary = lastPortal.summary || {};
    const bonusBalance = Number(portalSummary.bonus_balance) || 0;
    let appliedPromo = null;
    const methods = [
        { key: 'card', label: 'Карта' },
        { key: 'sbp', label: 'СБП' },
        { key: 'transfer', label: 'Перевод' }
    ];
    const tariffCards = Object.keys(MEMBERSHIP_LABELS).map(type => {
        const months = MEMBERSHIP_MONTHS[type];
        const price = MEMBERSHIP_PRICES[type];
        const saving = Math.round((1 - price / (MEMBERSHIP_PRICES.monthly * months)) * 100);
        return `<button type="button" class="tariff-card ${type === selectedType ? 'is-selected' : ''}" data-tariff="${type}"><span class="tariff-name">${MEMBERSHIP_LABELS[type]}</span><strong>${fmtMoney(price)}</strong><span>${fmtMoney(Math.round(price / months))} / месяц</span>${saving > 0 ? `<em>экономия ${saving}%</em>` : '<em>базовый тариф</em>'}</button>`;
    }).join('');
    const qrCells = Array.from({ length: 81 }, (_, i) => `<span class="${(i * 7 + i * i) % 5 < 2 ? 'on' : ''}"></span>`).join('');

    openModal(`
        <h2>Оплата абонемента</h2>
        <p class="muted modal-sub">${escapeHtml(client.club_name || 'Ваш клуб')}${currentEnd ? ` · текущий срок до ${fmtDate(currentEnd)}` : ''}</p>
        <form id="portalPayForm" class="modal-form">
            <div class="tariff-grid">${tariffCards}</div>
            <div class="form-group"><label>Способ оплаты</label><div class="pay-methods">${methods.map(m => `<button type="button" class="pay-method ${m.key === selectedMethod ? 'is-selected' : ''}" data-method="${m.key}">${m.label}</button>`).join('')}</div></div>
            <div class="pay-panel" id="payPanelCard">
                <div class="fake-card"><div class="fake-card-top"><span>FitLife Pay</span><span>DEMO</span></div><div class="fake-card-number" id="cardPreviewNumber">•••• •••• •••• ••••</div><div class="fake-card-bottom"><span id="cardPreviewName">CARDHOLDER</span><span id="cardPreviewExpiry">MM/YY</span></div></div>
                <div class="form-grid form-grid-2">
                    <div class="form-group"><label for="payCardNumber">Номер карты</label><input id="payCardNumber" inputmode="numeric" autocomplete="cc-number" maxlength="19" placeholder="4242 4242 4242 4242"></div>
                    <div class="form-group"><label for="payCardName">Имя на карте</label><input id="payCardName" autocomplete="cc-name" placeholder="IVAN IVANOV"></div>
                    <div class="form-group"><label for="payCardExpiry">Срок действия</label><input id="payCardExpiry" inputmode="numeric" autocomplete="cc-exp" maxlength="5" placeholder="12/28"></div>
                    <div class="form-group"><label for="payCardCvc">CVC</label><input id="payCardCvc" type="password" inputmode="numeric" autocomplete="cc-csc" maxlength="3" placeholder="123"></div>
                </div>
            </div>
            <div class="pay-panel" id="payPanelSbp" style="display:none;"><div class="demo-qr">${qrCells}</div><p class="muted" style="text-align:center;">Демо-QR для курсовой: сканировать не нужно, нажмите кнопку оплаты ниже.</p></div>
            <div class="pay-panel" id="payPanelTransfer" style="display:none;"><div class="pay-summary"><div><span>Получатель</span><strong>${escapeHtml(client.club_name || 'Фитнес-клуб')}</strong></div><div><span>Назначение</span><strong>Оплата абонемента</strong></div><div><span>Реквизиты</span><strong>Демо-счёт 40702 810 0000 0000 0001</strong></div></div></div>
            <div class="pay-discounts">
                <div class="form-group">
                    <label for="payPromoCode">Промокод</label>
                    <div class="pay-inline">
                        <input id="payPromoCode" type="text" autocomplete="off" placeholder="Например, FIT2026" value="${escapeHtml(portalPendingPromo)}">
                        <button type="button" class="btn btn-ghost" id="payPromoApplyBtn">Применить</button>
                    </div>
                    <p class="form-hint" id="payPromoHint">Доступные промокоды также показаны в личном кабинете.</p>
                </div>
                <div class="form-group">
                    <label for="payBonusSpent">Списать бонусы</label>
                    <div class="pay-inline">
                        <input id="payBonusSpent" type="number" min="0" max="${bonusBalance}" step="1" value="0" inputmode="numeric">
                        <button type="button" class="btn btn-ghost" id="payBonusMaxBtn">Максимум</button>
                    </div>
                    <p class="form-hint" id="payBonusHint">Доступно бонусов: ${bonusBalance}. Списать можно до 20% суммы после скидки.</p>
                </div>
            </div>
            <div class="pay-summary" style="margin-top:14px;">
                <div><span>Тариф</span><strong id="paySummaryType"></strong></div>
                <div><span>Новый период</span><strong id="paySummaryPeriod"></strong></div>
                <div><span>Способ оплаты</span><strong id="paySummaryMethod"></strong></div>
                <div><span>Стоимость тарифа</span><strong id="paySummaryBase"></strong></div>
                <div id="paySummaryPromoRow" style="display:none;"><span id="paySummaryPromoLabel">Скидка по промокоду</span><strong id="paySummaryPromo"></strong></div>
                <div id="paySummaryBonusRow" style="display:none;"><span>Списание бонусов</span><strong id="paySummaryBonus"></strong></div>
                <div><span>Начислится бонусов</span><strong id="paySummaryBonusEarned"></strong></div>
                <div class="pay-total"><span>Итого</span><strong id="paySummaryTotal"></strong></div>
            </div>
            <p class="form-hint">Демо-оплата для курсовой: данные карты никуда не отправляются и не сохраняются, а платёж и продление записываются в базу проекта.</p>
            <div class="modal-actions"><button type="submit" class="btn btn-primary" id="portalPaySubmit"></button><button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button></div>
        </form>`);

    const submitBtn = document.getElementById('portalPaySubmit');
    const promoInput = document.getElementById('payPromoCode');
    const promoApplyBtn = document.getElementById('payPromoApplyBtn');
    const promoHint = document.getElementById('payPromoHint');
    const bonusInput = document.getElementById('payBonusSpent');
    const bonusMaxBtn = document.getElementById('payBonusMaxBtn');
    const bonusHint = document.getElementById('payBonusHint');
    const getPaymentCalc = () => {
        const baseAmount = MEMBERSHIP_PRICES[selectedType];
        const promoDiscount = appliedPromo
            ? Math.round(baseAmount * Number(appliedPromo.discount_percent) / 100)
            : 0;
        const maxBonus = Math.min(bonusBalance, Math.floor((baseAmount - promoDiscount) * 0.2));
        const requestedBonus = Math.max(0, Math.trunc(Number(bonusInput.value) || 0));
        const bonusSpent = Math.min(requestedBonus, maxBonus);
        const total = Math.max(0, baseAmount - promoDiscount - bonusSpent);
        return {
            baseAmount,
            promoDiscount,
            maxBonus,
            requestedBonus,
            bonusSpent,
            total,
            bonusEarned: Math.floor(total * 0.05)
        };
    };
    const updateSummary = () => {
        const calc = getPaymentCalc();
        const start = currentEnd && currentEnd >= todayStr() ? addDays(currentEnd, 1) : todayStr();
        const end = addMonths(start, MEMBERSHIP_MONTHS[selectedType]);
        document.getElementById('paySummaryType').textContent = MEMBERSHIP_LABELS[selectedType];
        document.getElementById('paySummaryPeriod').textContent = `${fmtDate(start)} — ${fmtDate(end)}`;
        document.getElementById('paySummaryMethod').textContent = PAYMENT_LABELS[selectedMethod];
        document.getElementById('paySummaryBase').textContent = fmtMoney(calc.baseAmount);
        document.getElementById('paySummaryPromoRow').style.display = appliedPromo ? '' : 'none';
        if (appliedPromo) {
            document.getElementById('paySummaryPromoLabel').textContent = `Промокод ${appliedPromo.code} (−${appliedPromo.discount_percent}%)`;
            document.getElementById('paySummaryPromo').textContent = `−${fmtMoney(calc.promoDiscount)}`;
            promoHint.textContent = `Промокод применён: скидка ${appliedPromo.discount_percent}% (−${fmtMoney(calc.promoDiscount)}).`;
        }
        document.getElementById('paySummaryBonusRow').style.display = calc.bonusSpent > 0 ? '' : 'none';
        document.getElementById('paySummaryBonus').textContent = `−${fmtMoney(calc.bonusSpent)}`;
        document.getElementById('paySummaryBonusEarned').textContent = `+${calc.bonusEarned}`;
        document.getElementById('paySummaryTotal').textContent = fmtMoney(calc.total);
        bonusHint.textContent = calc.requestedBonus > calc.maxBonus
            ? `Для этого тарифа можно списать максимум ${calc.maxBonus} бонусов из ${bonusBalance} доступных.`
            : `Доступно бонусов: ${bonusBalance}. Для этого тарифа можно списать до ${calc.maxBonus}.`;
        submitBtn.textContent = `Оплатить ${fmtMoney(calc.total)}`;
        document.querySelectorAll('[data-tariff]').forEach(btn => btn.classList.toggle('is-selected', btn.dataset.tariff === selectedType));
        document.querySelectorAll('[data-method]').forEach(btn => btn.classList.toggle('is-selected', btn.dataset.method === selectedMethod));
        document.getElementById('payPanelCard').style.display = selectedMethod === 'card' ? '' : 'none';
        document.getElementById('payPanelSbp').style.display = selectedMethod === 'sbp' ? '' : 'none';
        document.getElementById('payPanelTransfer').style.display = selectedMethod === 'transfer' ? '' : 'none';
    };
    document.querySelectorAll('[data-tariff]').forEach(btn => btn.addEventListener('click', () => { selectedType = btn.dataset.tariff; updateSummary(); }));
    document.querySelectorAll('[data-method]').forEach(btn => btn.addEventListener('click', () => { selectedMethod = btn.dataset.method; updateSummary(); }));

    const applyPromoCode = async (rawCode) => {
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code) {
            appliedPromo = null;
            promoHint.textContent = 'Введите промокод или оставьте поле пустым.';
            updateSummary();
            return false;
        }
        promoApplyBtn.disabled = true;
        promoApplyBtn.textContent = 'Проверяем…';
        try {
            appliedPromo = await api('/api/me/promo/validate', {
                method: 'POST',
                body: { code, membership_type: selectedType }
            });
            promoInput.value = appliedPromo.code;
            updateSummary();
            return true;
        } catch (err) {
            appliedPromo = null;
            promoHint.textContent = err.message;
            updateSummary();
            return false;
        } finally {
            promoApplyBtn.disabled = false;
            promoApplyBtn.textContent = 'Применить';
        }
    };
    promoApplyBtn.addEventListener('click', () => applyPromoCode(promoInput.value));
    promoInput.addEventListener('input', () => {
        const code = promoInput.value.trim().toUpperCase();
        if (appliedPromo && appliedPromo.code !== code) {
            appliedPromo = null;
            promoHint.textContent = 'Нажмите «Применить», чтобы проверить промокод.';
            updateSummary();
        }
    });
    bonusInput.addEventListener('input', updateSummary);
    bonusMaxBtn.addEventListener('click', () => {
        bonusInput.value = getPaymentCalc().maxBonus;
        updateSummary();
    });
    if (portalPendingPromo) {
        const pendingPromo = portalPendingPromo;
        portalPendingPromo = '';
        applyPromoCode(pendingPromo);
    }

    const numberInput = document.getElementById('payCardNumber');
    const nameInput = document.getElementById('payCardName');
    const expiryInput = document.getElementById('payCardExpiry');
    const cvcInput = document.getElementById('payCardCvc');
    numberInput.addEventListener('input', () => {
        const digits = numberInput.value.replace(/[^0-9]/g, '').slice(0, 16);
        numberInput.value = (digits.match(/.{1,4}/g) || []).join(' ');
        document.getElementById('cardPreviewNumber').textContent = numberInput.value || '•••• •••• •••• ••••';
    });
    nameInput.addEventListener('input', () => {
        document.getElementById('cardPreviewName').textContent = nameInput.value.trim().toUpperCase() || 'CARDHOLDER';
    });
    expiryInput.addEventListener('input', () => {
        const digits = expiryInput.value.replace(/[^0-9]/g, '').slice(0, 4);
        expiryInput.value = digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
        document.getElementById('cardPreviewExpiry').textContent = expiryInput.value || 'MM/YY';
    });
    cvcInput.addEventListener('input', () => { cvcInput.value = cvcInput.value.replace(/[^0-9]/g, '').slice(0, 3); });
    updateSummary();

    document.getElementById('portalPayForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (selectedMethod === 'card') {
            const digits = numberInput.value.replace(/[^0-9]/g, '');
            const [mm, yy] = expiryInput.value.split('/').map(Number);
            const expiryDate = mm && yy ? new Date(2000 + yy, mm, 0) : null;
            if (digits.length !== 16) { showNotification('Введите 16 цифр номера карты', 'error'); numberInput.focus(); return; }
            if (nameInput.value.trim().length < 2) { showNotification('Укажите имя на карте', 'error'); nameInput.focus(); return; }
            if (!expiryDate || mm < 1 || mm > 12 || expiryDate < new Date()) { showNotification('Проверьте срок действия карты', 'error'); expiryInput.focus(); return; }
            if (cvcInput.value.length !== 3) { showNotification('Введите 3 цифры CVC', 'error'); cvcInput.focus(); return; }
        }
        const typedPromo = promoInput.value.trim().toUpperCase();
        if (typedPromo && (!appliedPromo || appliedPromo.code !== typedPromo)) {
            const promoOk = await applyPromoCode(typedPromo);
            if (!promoOk) {
                promoInput.focus();
                return;
            }
        }
        const calc = getPaymentCalc();
        bonusInput.value = calc.bonusSpent;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Обрабатываем оплату…';
        try {
            await new Promise(resolve => setTimeout(resolve, 900));
            const result = await api('/api/me/renew', {
                method: 'POST',
                body: {
                    membership_type: selectedType,
                    payment_method: selectedMethod,
                    promo_code: appliedPromo ? appliedPromo.code : null,
                    bonus_spent: calc.bonusSpent
                }
            });
            try { await loadClientPortal(); } catch { /* чек всё равно покажем */ }
            showPortalReceipt(result, selectedMethod);
            showNotification('Оплата прошла, абонемент продлён', 'success');
        } catch (err) {
            showNotification(err.message, 'error');
            submitBtn.disabled = false;
            updateSummary();
        }
    });
}

function showPortalReceipt(result, method) {
    const extraRows = [];
    if (Number(result.base_price) > Number(result.price)) {
        extraRows.push(`<div><span>Стоимость тарифа</span><strong>${fmtMoney(result.base_price)}</strong></div>`);
    }
    if (result.promo_code) {
        extraRows.push(`<div><span>Промокод ${escapeHtml(result.promo_code)}</span><strong>−${fmtMoney(result.promo_discount)}</strong></div>`);
    }
    if (Number(result.bonus_spent) > 0) {
        extraRows.push(`<div><span>Списано бонусов</span><strong>−${result.bonus_spent}</strong></div>`);
    }
    if (Number(result.bonus_earned) > 0) {
        extraRows.push(`<div><span>Начислено бонусов</span><strong>+${result.bonus_earned}</strong></div>`);
    }
    if (result.bonus_balance !== undefined && result.bonus_balance !== null) {
        extraRows.push(`<div><span>Баланс бонусов</span><strong>${result.bonus_balance}</strong></div>`);
    }
    openModal(`
        <div class="receipt">
            <div class="receipt-check">✓</div>
            <h2>Оплата прошла</h2>
            <p class="muted">Абонемент продлён до ${fmtDate(result.end_date)}</p>
            <div class="receipt-details">
                <div><span>Тариф</span><strong>${escapeHtml(MEMBERSHIP_LABELS[result.type] || result.type)}</strong></div>
                <div><span>Период</span><strong>${fmtDate(result.start_date)} — ${fmtDate(result.end_date)}</strong></div>
                ${extraRows.join('')}
                <div><span>Сумма</span><strong>${fmtMoney(result.price)}</strong></div>
                <div><span>Способ оплаты</span><strong>${escapeHtml(PAYMENT_LABELS[method] || method)}</strong></div>
                <div><span>Номер платежа</span><strong>${result.payment_id ? `№ ${result.payment_id}` : '—'}</strong></div>
            </div>
            <button class="btn btn-primary" onclick="closeModal()">Готово</button>
        </div>`);
}

// ==================== КЛИЕНТЫ ====================

async function loadClients() {
    clientsCache = await api('/api/clients' + clubQuery());
    renderClientsTable();
}

function renderClientsTable() {
    const query = document.getElementById('searchInput').value.trim().toLowerCase();
    const status = document.getElementById('statusFilter').value;
    const tbody = document.getElementById('clientsTableBody');

    const list = clientsCache.filter(c => {
        if (status && c.status !== status) return false;
        if (!query) return true;
        return [c.full_name, c.phone, c.email].some(v => String(v || '').toLowerCase().includes(query));
    });

    if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="8" class="table-empty">${clientsCache.length ? 'Ничего не найдено' : 'Клиентов пока нет — добавьте первого'}</td></tr>`;
        return;
    }

    tbody.innerHTML = list.map(c => {
        const end = c.membership_end_date;
        const left = end ? daysBetween(todayStr(), end) : null;
        let endHtml = '—';
        if (end) {
            const cls = left < 0 ? 'end-expired' : left <= 7 ? 'end-soon' : '';
            const note = left < 0 ? `просрочен на ${Math.abs(left)} дн.` : left === 0 ? 'сегодня' : `${left} дн.`;
            endHtml = `<div class="${cls}">${fmtDate(end)}</div><div class="cell-sub">${note}</div>`;
        }
        return `
        <tr>
            <td>
                <div class="cell-main">${escapeHtml(c.full_name)}</div>
                <div class="cell-sub">${escapeHtml(c.phone)}</div>
            </td>
            <td><span class="club-tag">${escapeHtml(c.club_name || '—')}</span></td>
            <td>${escapeHtml(MEMBERSHIP_LABELS[c.membership_type] || c.membership_type)}</td>
            <td>${endHtml}</td>
            <td><span class="${statusClass(c.status)}">${statusLabel(c.status)}</span></td>
            <td>${c.visits_count || 0}</td>
            <td>${fmtMoney(c.total_paid)}</td>
            <td>
                <div class="actions">
                    <button class="btn btn-success btn-sm" onclick="openClientCard(${c.id})">Открыть</button>
                    <button class="btn btn-primary btn-sm" onclick="registerVisit(${c.id})" ${c.status !== 'active' ? `disabled title="${statusLabel(c.status)}"` : ''}>Визит</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function openClientForm(client = null) {
    const isEdit = !!client;
    const selectedClub = client ? client.club_id : (getSelectedClubId() || '');
    const clubOptions = clubsCache.map(c =>
        `<option value="${c.id}" ${Number(selectedClub) === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    const type = client ? client.membership_type : 'monthly';

    openModal(`
        <h2>${isEdit ? 'Редактировать клиента' : 'Новый клиент'}</h2>
        <form id="clientForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="clientClub">Клуб *</label>
                    <select id="clientClub" required ${isAdmin() ? '' : 'disabled'}>${clubOptions}</select>
                </div>
                <div class="form-group">
                    <label for="fullName">ФИО *</label>
                    <input type="text" id="fullName" required value="${client ? escapeHtml(client.full_name) : ''}">
                </div>
                <div class="form-group">
                    <label for="phone">Телефон *</label>
                    <input type="tel" id="phone" required value="${client ? escapeHtml(client.phone) : ''}">
                </div>
                <div class="form-group">
                    <label for="email">Email</label>
                    <input type="email" id="email" value="${client ? escapeHtml(client.email || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="birthDate">Дата рождения</label>
                    <input type="date" id="birthDate" value="${client ? (client.birth_date || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="address">Адрес</label>
                    <input type="text" id="address" value="${client ? escapeHtml(client.address || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="membershipType">Тип абонемента</label>
                    <select id="membershipType">
                        ${Object.keys(MEMBERSHIP_LABELS).map(k =>
                            `<option value="${k}" ${type === k ? 'selected' : ''}>${MEMBERSHIP_LABELS[k]} — ${MEMBERSHIP_PRICES[k].toLocaleString('ru-RU')} ₽</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="startDate">Дата начала</label>
                    <input type="date" id="startDate" value="${client ? (client.start_date || todayStr()) : todayStr()}">
                </div>
                <div class="form-group">
                    <label for="price">Стоимость, ₽</label>
                    <input type="number" id="price" min="0" value="${client ? client.price : MEMBERSHIP_PRICES[type]}">
                </div>
                <div class="form-group">
                    <label for="notes">Примечания</label>
                    <input type="text" id="notes" value="${client ? escapeHtml(client.notes || '') : ''}">
                </div>
            </div>
            ${!isEdit ? '<p class="form-hint">Абонемент и срок окончания будут созданы автоматически.</p>' : ''}
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${isEdit ? 'Сохранить' : 'Добавить клиента'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);

    const typeSelect = document.getElementById('membershipType');
    const priceInput = document.getElementById('price');
    typeSelect.addEventListener('change', () => { priceInput.value = MEMBERSHIP_PRICES[typeSelect.value]; });

    document.getElementById('clientForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            club_id: Number(document.getElementById('clientClub').value),
            full_name: document.getElementById('fullName').value.trim(),
            phone: document.getElementById('phone').value.trim(),
            email: document.getElementById('email').value.trim(),
            birth_date: document.getElementById('birthDate').value || null,
            address: document.getElementById('address').value.trim(),
            membership_type: typeSelect.value,
            start_date: document.getElementById('startDate').value || todayStr(),
            price: parseFloat(priceInput.value) || MEMBERSHIP_PRICES[typeSelect.value],
            notes: document.getElementById('notes').value.trim()
        };
        if (!body.club_id) { showNotification('Выберите клуб', 'error'); return; }
        try {
            if (isEdit) {
                await api(`/api/clients/${client.id}`, { method: 'PUT', body });
                showNotification('Клиент обновлён', 'success');
            } else {
                const res = await api('/api/clients', { method: 'POST', body });
                showNotification(`Клиент добавлен, абонемент действует до ${fmtDate(res.membership_end)}`, 'success');
            }
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function openClientCard(id) {
    try {
        const [client, memberships, payments, visits] = await Promise.all([
            api(`/api/clients/${id}`),
            api(`/api/clients/${id}/memberships`),
            api(`/api/clients/${id}/payments`),
            api(`/api/clients/${id}/visits`)
        ]);

        const end = client.membership_end_date;
        const left = end ? daysBetween(todayStr(), end) : null;
        let endNote = '—';
        if (end) {
            endNote = left < 0 ? `истёк ${Math.abs(left)} дн. назад` : left === 0 ? 'истекает сегодня' : `осталось ${left} ${plural(left, 'день', 'дня', 'дней')}`;
        }
        const frozen = client.status === 'frozen';

        const payRows = payments.length
            ? payments.slice(0, 8).map(p => `
                <tr>
                    <td>${fmtDate(p.payment_date)}</td>
                    <td>${fmtMoney(p.amount)}</td>
                    <td>${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method)}</td>
                    <td>${escapeHtml(p.description || '—')}</td>
                </tr>`).join('')
            : '<tr><td colspan="4" class="table-empty">Платежей нет</td></tr>';

        const visitRows = visits.length
            ? visits.slice(0, 8).map(v => `
                <tr>
                    <td>${fmtDate(v.visit_date)}</td>
                    <td>${String(v.check_in_time || '').slice(0, 5)}</td>
                    <td>${escapeHtml(v.created_by_name || '—')}</td>
                </tr>`).join('')
            : '<tr><td colspan="3" class="table-empty">Посещений нет</td></tr>';

        const membershipRows = memberships.length
            ? memberships.slice(0, 6).map(m => `
                <tr>
                    <td>${escapeHtml(MEMBERSHIP_LABELS[m.type] || m.type)}</td>
                    <td>${fmtDate(m.start_date)} — ${fmtDate(m.end_date)}</td>
                    <td>${fmtMoney(m.price)}</td>
                    <td><span class="${statusClass(m.status)}">${statusLabel(m.status)}</span></td>
                </tr>`).join('')
            : '<tr><td colspan="4" class="table-empty">Нет данных</td></tr>';

        openModal(`
            <div class="client-head">
                <div>
                    <h2>${escapeHtml(client.full_name)}</h2>
                    <div class="client-head-meta">
                        <span class="club-tag">${escapeHtml(client.club_name || '—')}</span>
                        <span class="${statusClass(client.status)}">${statusLabel(client.status)}</span>
                    </div>
                </div>
                <div class="client-head-actions">
                    <button class="btn btn-primary btn-sm" onclick="openClientForm(${JSON.stringify(client).replace(/"/g, '&quot;')})">Редактировать</button>
                </div>
            </div>

            <div class="info-grid">
                <div><span>Телефон</span><strong>${escapeHtml(client.phone)}</strong></div>
                <div><span>Email</span><strong>${escapeHtml(client.email || '—')}</strong></div>
                <div><span>Дата рождения</span><strong>${client.birth_date ? fmtDate(client.birth_date) : '—'}</strong></div>
                <div><span>Адрес</span><strong>${escapeHtml(client.address || '—')}</strong></div>
                <div><span>Абонемент</span><strong>${escapeHtml(MEMBERSHIP_LABELS[client.membership_type] || client.membership_type)} · ${fmtMoney(client.price)}</strong></div>
                <div><span>Окончание</span><strong>${end ? fmtDate(end) : '—'} <em class="cell-sub">(${endNote})</em></strong></div>
                <div><span>Оплачено всего</span><strong>${fmtMoney(client.total_paid)}</strong></div>
                <div><span>Посещений</span><strong>${client.visits_count || 0}</strong></div>
                ${client.notes ? `<div class="span-2"><span>Примечания</span><strong>${escapeHtml(client.notes)}</strong></div>` : ''}
            </div>

            <div class="card-actions">
                <button class="btn btn-primary" onclick="registerVisit(${client.id})" ${client.status !== 'active' ? 'disabled' : ''}>Отметить визит</button>
                <button class="btn btn-success" onclick="openPaymentForm(${client.id})">Добавить платёж</button>
                <button class="btn btn-accent" onclick="openRenew(${client.id}, '${escapeHtml(client.full_name)}', '${end || ''}', '${client.membership_type}')">Продлить абонемент</button>
                ${frozen
                    ? `<button class="btn btn-frozen" onclick="unfreezeClient(${client.id})">Разморозить</button>`
                    : `<button class="btn btn-frozen" onclick="openFreeze(${client.id}, '${escapeHtml(client.full_name)}')">Заморозить</button>`}
                <button class="btn btn-danger" onclick="deleteClient(${client.id}, '${escapeHtml(client.full_name)}')">Удалить</button>
            </div>

            <div class="card-section">
                <h3>История абонементов</h3>
                <div class="table-wrap"><table>
                    <thead><tr><th>Тип</th><th>Период</th><th>Стоимость</th><th>Статус</th></tr></thead>
                    <tbody>${membershipRows}</tbody>
                </table></div>
            </div>

            <div class="card-two-col">
                <div class="card-section">
                    <h3>Последние платежи</h3>
                    <div class="table-wrap"><table>
                        <thead><tr><th>Дата</th><th>Сумма</th><th>Способ</th><th>Описание</th></tr></thead>
                        <tbody>${payRows}</tbody>
                    </table></div>
                </div>
                <div class="card-section">
                    <h3>Последние посещения</h3>
                    <div class="table-wrap"><table>
                        <thead><tr><th>Дата</th><th>Время</th><th>Сотрудник</th></tr></thead>
                        <tbody>${visitRows}</tbody>
                    </table></div>
                </div>
            </div>
        `, { wide: true });
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function registerVisit(clientId) {
    try {
        await api('/api/visits', { method: 'POST', body: { client_id: clientId } });
        showNotification('Посещение зарегистрировано', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openQuickVisit() {
    if (!clientsCache.length) {
        showNotification('Сначала загрузите список клиентов', 'info');
    }
    const activeClients = clientsCache.filter(c => c.status === 'active');
    const rows = activeClients.length
        ? activeClients.map(c => `
            <button type="button" class="pick-item" onclick="registerVisit(${c.id})">
                <span>
                    <strong>${escapeHtml(c.full_name)}</strong>
                    <em>${escapeHtml(c.phone)} · ${escapeHtml(c.club_name || '')}</em>
                </span>
                <span class="pick-plus">+ Визит</span>
            </button>`).join('')
        : '<div class="empty-state">Нет клиентов с активным абонементом</div>';

    openModal(`
        <h2>Отметить визит</h2>
        <p class="muted modal-sub">Выберите клиента с активным абонементом</p>
        <input type="text" id="quickVisitSearch" placeholder="Поиск по имени или телефону..." oninput="filterPickList(this.value)">
        <div class="pick-list" id="pickList">${rows}</div>
    `);
    setTimeout(() => { const el = document.getElementById('quickVisitSearch'); if (el) el.focus(); }, 50);
}

function filterPickList(query) {
    const q = query.trim().toLowerCase();
    document.querySelectorAll('#pickList .pick-item').forEach(el => {
        el.style.display = el.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
}

function openPaymentForm(clientId) {
    openModal(`
        <h2>Добавить платёж</h2>
        <form id="paymentForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="payAmount">Сумма, ₽ *</label>
                    <input type="number" id="payAmount" min="1" required placeholder="5000">
                </div>
                <div class="form-group">
                    <label for="payMethod">Способ оплаты</label>
                    <select id="payMethod">
                        <option value="cash">Наличные</option>
                        <option value="card">Карта</option>
                        <option value="transfer">Перевод</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="payDate">Дата</label>
                    <input type="date" id="payDate" value="${todayStr()}">
                </div>
                <div class="form-group">
                    <label for="payDesc">Описание</label>
                    <input type="text" id="payDesc" placeholder="Оплата абонемента">
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">Добавить платёж</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('paymentForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/payments', {
                method: 'POST',
                body: {
                    client_id: clientId,
                    amount: parseFloat(document.getElementById('payAmount').value),
                    payment_method: document.getElementById('payMethod').value,
                    payment_date: document.getElementById('payDate').value || todayStr(),
                    description: document.getElementById('payDesc').value.trim() || 'Оплата абонемента'
                }
            });
            showNotification('Платёж добавлен', 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

function openFreeze(clientId, name) {
    openModal(`
        <h2>Заморозить абонемент</h2>
        <p class="muted modal-sub">${escapeHtml(name)}</p>
        <form id="freezeForm" class="modal-form">
            <div class="form-group">
                <label for="freezeUntil">Заморозить до (необязательно)</label>
                <input type="date" id="freezeUntil" min="${todayStr()}">
            </div>
            <p class="form-hint">Пока абонемент заморожен, визиты недоступны. После разморозки срок действия продлится на число дней заморозки.</p>
            <div class="modal-actions">
                <button type="submit" class="btn btn-frozen">Заморозить</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('freezeForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api(`/api/clients/${clientId}/freeze`, {
                method: 'POST',
                body: { until: document.getElementById('freezeUntil').value || null }
            });
            showNotification('Абонемент заморожен', 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function unfreezeClient(clientId) {
    if (!confirm('Разморозить абонемент клиента? Срок действия продлится на дни заморозки.')) return;
    try {
        const res = await api(`/api/clients/${clientId}/unfreeze`, { method: 'POST' });
        showNotification(res.message || 'Абонемент разморожен', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openRenew(clientId, name, endDate, currentType) {
    const type = MEMBERSHIP_MONTHS[currentType] ? currentType : 'monthly';
    openModal(`
        <h2>Продлить абонемент</h2>
        <p class="muted modal-sub">${escapeHtml(name)}${endDate ? ` · текущий действует до ${fmtDate(endDate)}` : ''}</p>
        <form id="renewForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="renewType">Тип абонемента</label>
                    <select id="renewType">
                        ${Object.keys(MEMBERSHIP_LABELS).map(k =>
                            `<option value="${k}" ${k === type ? 'selected' : ''}>${MEMBERSHIP_LABELS[k]} — ${MEMBERSHIP_PRICES[k].toLocaleString('ru-RU')} ₽</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="renewPrice">Стоимость, ₽</label>
                    <input type="number" id="renewPrice" min="0" value="${MEMBERSHIP_PRICES[type]}">
                </div>
            </div>
            <div class="renew-preview" id="renewPreview"></div>
            <label class="checkbox-row">
                <input type="checkbox" id="renewPay" checked>
                <span>Принять оплату сейчас</span>
            </label>
            <div class="form-grid form-grid-2" id="renewPayFields">
                <div class="form-group">
                    <label for="renewMethod">Способ оплаты</label>
                    <select id="renewMethod">
                        <option value="cash">Наличные</option>
                        <option value="card">Карта</option>
                        <option value="transfer">Перевод</option>
                    </select>
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">Продлить</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);

    const typeSel = document.getElementById('renewType');
    const priceInput = document.getElementById('renewPrice');
    const payCheck = document.getElementById('renewPay');
    const payFields = document.getElementById('renewPayFields');

    const updatePreview = () => {
        const t = typeSel.value;
        const start = endDate && endDate >= todayStr() ? addDays(endDate, 1) : todayStr();
        const end = addMonths(start, MEMBERSHIP_MONTHS[t]);
        document.getElementById('renewPreview').innerHTML =
            `Новый период: <strong>${fmtDate(start)} — ${fmtDate(end)}</strong> (${MEMBERSHIP_MONTHS[t]} ${plural(MEMBERSHIP_MONTHS[t], 'месяц', 'месяца', 'месяцев')})`;
    };
    typeSel.addEventListener('change', () => { priceInput.value = MEMBERSHIP_PRICES[typeSel.value]; updatePreview(); });
    payCheck.addEventListener('change', () => { payFields.style.display = payCheck.checked ? '' : 'none'; });
    updatePreview();

    document.getElementById('renewForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const res = await api(`/api/clients/${clientId}/renew`, {
                method: 'POST',
                body: {
                    membership_type: typeSel.value,
                    price: parseFloat(priceInput.value) || MEMBERSHIP_PRICES[typeSel.value],
                    payment_method: payCheck.checked ? document.getElementById('renewMethod').value : null,
                    description: 'Продление абонемента'
                }
            });
            showNotification(`Абонемент продлён до ${fmtDate(res.end_date)}`, 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClient(id, name) {
    if (!confirm(`Удалить клиента ${name || ''}? Все его платежи и посещения также будут удалены.`)) return;
    try {
        await api(`/api/clients/${id}`, { method: 'DELETE' });
        showNotification('Клиент удалён', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== ПЛАТЕЖИ / ПОСЕЩЕНИЯ ====================

async function loadPayments() {
    const payments = await api('/api/payments' + clubQuery());
    document.getElementById('paymentsCount').textContent = payments.length;
    const tbody = document.getElementById('paymentsTableBody');
    if (!payments.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Платежей пока нет</td></tr>';
        return;
    }
    tbody.innerHTML = payments.map(p => `
        <tr>
            <td>${fmtDate(p.payment_date)}</td>
            <td><span class="link" onclick="openClientCard(${p.client_id})">${escapeHtml(p.full_name)}</span></td>
            <td><span class="club-tag">${escapeHtml(p.club_name || '—')}</span></td>
            <td class="cell-money">${fmtMoney(p.amount)}</td>
            <td>${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method)}</td>
            <td>${escapeHtml(p.description || '—')}</td>
            <td>${escapeHtml(p.created_by_name || '—')}</td>
        </tr>`).join('');
}

async function loadVisits() {
    const visits = await api('/api/visits' + clubQuery());
    document.getElementById('visitsCount').textContent = visits.length;
    const tbody = document.getElementById('visitsTableBody');
    if (!visits.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Посещений пока нет</td></tr>';
        return;
    }
    tbody.innerHTML = visits.map(v => `
        <tr>
            <td>${fmtDate(v.visit_date)}</td>
            <td>${String(v.check_in_time || '').slice(0, 5)}</td>
            <td><span class="link" onclick="openClientCard(${v.client_id})">${escapeHtml(v.full_name)}</span></td>
            <td><span class="club-tag">${escapeHtml(v.club_name || '—')}</span></td>
            <td>${escapeHtml(v.created_by_name || '—')}</td>
        </tr>`).join('');
}

function exportCsv(kind) {
    window.location.href = `/api/export/${kind}.csv${clubQuery()}`;
}

// ==================== РАСПИСАНИЕ ====================

async function initScheduleView() {
    await loadClubs();
    const sel = document.getElementById('scheduleClub');
    if (!clubsCache.length) {
        document.getElementById('scheduleWeek').innerHTML = '<div class="empty-state">Нет доступных клубов</div>';
        return;
    }
    if (!scheduleClubId || !clubsCache.some(c => c.id === scheduleClubId)) {
        const filterClub = getSelectedClubId();
        scheduleClubId = filterClub || clubsCache[0].id;
    }
    sel.value = String(scheduleClubId);
    await loadSchedule();
}

async function loadSchedule() {
    if (!scheduleClubId) return;
    const schedule = await api(`/api/clubs/${scheduleClubId}/schedule`);
    const byDay = {};
    for (let d = 1; d <= 7; d++) byDay[d] = [];
    schedule.forEach(item => { if (byDay[item.day_of_week]) byDay[item.day_of_week].push(item); });

    const todayDow = ((new Date().getDay() + 6) % 7) + 1;
    document.getElementById('scheduleWeek').innerHTML = [1, 2, 3, 4, 5, 6, 7].map(day => {
        const items = byDay[day];
        const body = items.length
            ? items.map(i => `
                <div class="schedule-item">
                    <div class="schedule-item-head">
                        <div class="time">${i.start_time}–${i.end_time}</div>
                        <div class="schedule-item-actions">
                            <button class="icon-btn" title="Редактировать" onclick="openClassForm(${i.id})">
                                <svg viewBox="0 0 24 24"><path d="M4 20h4l10.5-10.5-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
                            </button>
                            <button class="icon-btn danger" title="Удалить" onclick="deleteClass(${i.id})">
                                <svg viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/></svg>
                            </button>
                        </div>
                    </div>
                    <div class="title">${escapeHtml(i.title)}</div>
                    <div class="trainer">${escapeHtml(i.trainer || '')}${i.room ? ' · ' + escapeHtml(i.room) : ''} · до ${i.capacity} чел.</div>
                </div>`).join('')
            : '<div class="schedule-empty">Нет занятий</div>';
        return `<div class="schedule-day ${day === todayDow ? 'today' : ''}">
            <h4>${DAY_NAMES[day]}${day === todayDow ? ' <span class="today-tag">сегодня</span>' : ''}</h4>${body}
        </div>`;
    }).join('');
}

async function openClassForm(classId = null) {
    if (!scheduleClubId) { showNotification('Выберите клуб', 'error'); return; }
    let cls = null;
    if (classId) {
        const schedule = await api(`/api/clubs/${scheduleClubId}/schedule`);
        cls = schedule.find(c => c.id === classId);
        if (!cls) { showNotification('Занятие не найдено', 'error'); return; }
    }
    openModal(`
        <h2>${cls ? 'Редактировать занятие' : 'Новое занятие'}</h2>
        <form id="classForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="classTitle">Название *</label>
                    <input type="text" id="classTitle" required value="${cls ? escapeHtml(cls.title) : ''}">
                </div>
                <div class="form-group">
                    <label for="classTrainer">Тренер</label>
                    <input type="text" id="classTrainer" value="${cls ? escapeHtml(cls.trainer || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="classDay">День недели</label>
                    <select id="classDay">
                        ${[1, 2, 3, 4, 5, 6, 7].map(d => `<option value="${d}" ${cls && cls.day_of_week === d ? 'selected' : ''}>${DAY_NAMES[d]}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="classRoom">Зал</label>
                    <input type="text" id="classRoom" value="${cls ? escapeHtml(cls.room || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="classStart">Начало *</label>
                    <input type="time" id="classStart" required value="${cls ? cls.start_time : '18:00'}">
                </div>
                <div class="form-group">
                    <label for="classEnd">Окончание *</label>
                    <input type="time" id="classEnd" required value="${cls ? cls.end_time : '19:00'}">
                </div>
                <div class="form-group">
                    <label for="classCapacity">Мест</label>
                    <input type="number" id="classCapacity" min="1" value="${cls ? cls.capacity : 20}">
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${cls ? 'Сохранить' : 'Добавить занятие'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('classForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            club_id: scheduleClubId,
            title: document.getElementById('classTitle').value.trim(),
            trainer: document.getElementById('classTrainer').value.trim(),
            day_of_week: Number(document.getElementById('classDay').value),
            room: document.getElementById('classRoom').value.trim(),
            start_time: document.getElementById('classStart').value,
            end_time: document.getElementById('classEnd').value,
            capacity: Number(document.getElementById('classCapacity').value) || 20
        };
        if (body.end_time <= body.start_time) {
            showNotification('Время окончания должно быть позже начала', 'error');
            return;
        }
        try {
            if (cls) await api(`/api/schedule/${cls.id}`, { method: 'PUT', body });
            else await api('/api/schedule', { method: 'POST', body });
            showNotification(cls ? 'Занятие обновлено' : 'Занятие добавлено', 'success');
            closeModal();
            await loadSchedule();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClass(id) {
    if (!confirm('Удалить занятие из расписания?')) return;
    try {
        await api(`/api/schedule/${id}`, { method: 'DELETE' });
        showNotification('Занятие удалено', 'success');
        await loadSchedule();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== СОТРУДНИКИ ====================

async function loadUsers() {
    const users = await api('/api/users');
    const tbody = document.getElementById('usersTableBody');
    tbody.innerHTML = users.map(u => `
        <tr>
            <td>
                <div class="cell-main">${escapeHtml(u.username)}${u.id === currentUser.id ? ' <span class="badge badge-muted">это вы</span>' : ''}</div>
            </td>
            <td><span class="badge ${u.role === 'admin' ? 'badge-accent' : 'badge-green'}">${ROLE_LABELS[u.role] || u.role}</span></td>
            <td>${u.role === 'admin' ? '<span class="muted">вся сеть</span>' : escapeHtml(u.club_name || '—')}</td>
            <td>${fmtDate(u.created_at)}</td>
            <td>
                ${u.id === currentUser.id ? '' : `<button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id}, '${escapeHtml(u.username)}')">Удалить</button>`}
            </td>
        </tr>`).join('');
    toggleUserClubSelect();
}

async function deleteUser(id, name) {
    if (!confirm(`Удалить сотрудника ${name}?`)) return;
    try {
        await api(`/api/users/${id}`, { method: 'DELETE' });
        showNotification('Сотрудник удалён', 'success');
        await loadUsers();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== МОДАЛЬНОЕ ОКНО ====================

function openModal(html, { wide = false } = {}) {
    const dialog = document.getElementById('modalDialog');
    dialog.classList.toggle('modal-wide', wide);
    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modal').classList.add('open');
}

function closeModal() {
    document.getElementById('modal').classList.remove('open');
    document.getElementById('modalBody').innerHTML = '';
}

// ==================== ГРАФИКИ (SVG) ====================

const tipEl = () => document.getElementById('chartTip');

function showTip(html, clientX, clientY) {
    const tip = tipEl();
    tip.innerHTML = html;
    tip.classList.add('show');
    const rect = tip.getBoundingClientRect();
    let x = clientX + 14;
    let y = clientY - rect.height - 12;
    if (x + rect.width > window.innerWidth - 8) x = clientX - rect.width - 14;
    if (y < 8) y = clientY + 16;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
}

function hideTip() {
    tipEl().classList.remove('show');
}

function niceScale(max, tickCount = 4) {
    if (max <= 0) return { max: tickCount, step: 1 };
    const raw = max / tickCount;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    return { max: Math.ceil(max / step) * step, step };
}

function truncate(str, n) {
    const s = String(str || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function renderColumnChart(el, opts) {
    const { data, labelKey, valueKey, formatLabel, formatValue, formatTick, tooltipTitle } = opts;
    if (!el || !data || !data.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const H = 240;
    const pad = { l: 52, r: 14, t: 22, b: 28 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const values = data.map(d => Number(d[valueKey]) || 0);
    const scale = niceScale(Math.max(...values, 1));
    const y = (v) => pad.t + plotH * (1 - v / scale.max);
    const band = plotW / data.length;
    const barW = Math.min(24, Math.max(6, band * 0.56));
    const labelEvery = band < 36 ? 2 : 1;
    const last = data.length - 1;
    const maxIdx = values.indexOf(Math.max(...values));

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;

    // Сетка и подписи оси Y
    for (let v = 0; v <= scale.max + 0.0001; v += scale.step) {
        const gy = y(v);
        svg += `<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" class="${v === 0 ? 'chart-axis' : 'chart-grid'}"/>`;
        svg += `<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" class="chart-tick">${formatTick(v)}</text>`;
    }

    data.forEach((d, i) => {
        const v = values[i];
        const cx = pad.l + band * i + band / 2;
        const x = cx - barW / 2;
        const top = y(v);
        const h = pad.t + plotH - top;
        if (v > 0) {
            const r = Math.min(4, barW / 2, h);
            svg += `<path class="chart-bar" d="M${x},${top + h} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + barW - r},${top} Q${x + barW},${top} ${x + barW},${top + r} L${x + barW},${top + h} Z"/>`;
        }
        if (i % labelEvery === 0 || i === last) {
            svg += `<text x="${cx}" y="${H - 8}" text-anchor="middle" class="chart-tick">${escapeHtml(formatLabel(d[labelKey]))}</text>`;
        }
        svg += `<rect x="${pad.l + band * i}" y="${pad.t}" width="${band}" height="${plotH}" fill="transparent" class="chart-hit" data-i="${i}"/>`;
    });

    // Прямая подпись только у последнего столбца (текущий период)
    if (values[last] > 0) {
        const cx = pad.l + band * last + band / 2;
        const top = y(values[last]);
        const labelText = formatTick(values[last]);
        const anchor = cx > W - pad.r - 40 ? 'end' : 'middle';
        const lx = anchor === 'end' ? Math.min(cx + barW / 2, W - pad.r) : cx;
        svg += `<text x="${lx}" y="${Math.max(top - 7, 11)}" text-anchor="${anchor}" class="chart-label">${escapeHtml(labelText)}</text>`;
    }

    svg += '</svg>';
    el.innerHTML = svg;

    el.querySelectorAll('.chart-hit').forEach(hit => {
        const i = Number(hit.dataset.i);
        const d = data[i];
        hit.addEventListener('mousemove', (e) => {
            showTip(`<div class="tip-title">${escapeHtml(tooltipTitle(d[labelKey]))}</div>
                     <div class="tip-value">${escapeHtml(formatValue(values[i]))}</div>`, e.clientX, e.clientY);
        });
        hit.addEventListener('mouseleave', hideTip);
    });
}

function renderLineChart(el, opts) {
    const { data, labelKey, valueKey, formatLabel, formatValue, formatTick, tooltipTitle } = opts;
    if (!el || !data || !data.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const H = 240;
    const pad = { l: 44, r: 18, t: 22, b: 28 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const values = data.map(d => Number(d[valueKey]) || 0);
    const scale = niceScale(Math.max(...values, 1));
    const n = data.length;
    const x = (i) => pad.l + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = (v) => pad.t + plotH * (1 - v / scale.max);
    const labelEvery = n > 10 ? 3 : n > 7 ? 2 : 1;

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    for (let v = 0; v <= scale.max + 0.0001; v += scale.step) {
        const gy = y(v);
        svg += `<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" class="${v === 0 ? 'chart-axis' : 'chart-grid'}"/>`;
        svg += `<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" class="chart-tick">${formatTick(v)}</text>`;
    }

    const pts = data.map((d, i) => `${x(i)},${y(values[i])}`);
    const areaPath = `M${x(0)},${y(0)} L${pts.join(' L')} L${x(n - 1)},${y(0)} Z`;
    svg += `<path d="${areaPath}" class="chart-area"/>`;
    svg += `<path d="M${pts.join(' L')}" class="chart-line"/>`;

    data.forEach((d, i) => {
        if (i % labelEvery === 0 || i === n - 1) {
            svg += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="chart-tick">${escapeHtml(formatLabel(d[labelKey]))}</text>`;
        }
    });

    // Точка на конце линии с обводкой цветом поверхности
    const lastX = x(n - 1);
    const lastY = y(values[n - 1]);
    svg += `<circle cx="${lastX}" cy="${lastY}" r="4" class="chart-dot"/>`;
    if (values[n - 1] > 0) {
        const anchor = lastX > W - pad.r - 30 ? 'end' : 'middle';
        svg += `<text x="${lastX}" y="${Math.max(lastY - 10, 11)}" text-anchor="${anchor}" class="chart-label">${escapeHtml(formatTick(values[n - 1]))}</text>`;
    }

    // Слой наведения
    svg += `<line id="lineCross" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + plotH}" class="chart-cross" style="opacity:0"/>`;
    svg += `<circle id="lineHoverDot" r="5" class="chart-dot hover-dot" style="opacity:0"/>`;
    svg += `<rect x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" class="chart-hit-line"/>`;
    svg += '</svg>';
    el.innerHTML = svg;

    const hit = el.querySelector('.chart-hit-line');
    const cross = el.querySelector('#lineCross');
    const dot = el.querySelector('#lineHoverDot');
    hit.addEventListener('mousemove', (e) => {
        const rect = el.querySelector('svg').getBoundingClientRect();
        const mx = e.clientX - rect.left;
        let idx = 0;
        let best = Infinity;
        for (let i = 0; i < n; i++) {
            const dist = Math.abs(x(i) - mx);
            if (dist < best) { best = dist; idx = i; }
        }
        const px = x(idx);
        const py = y(values[idx]);
        cross.setAttribute('x1', px);
        cross.setAttribute('x2', px);
        cross.style.opacity = 1;
        dot.setAttribute('cx', px);
        dot.setAttribute('cy', py);
        dot.style.opacity = 1;
        showTip(`<div class="tip-title">${escapeHtml(tooltipTitle(data[idx][labelKey]))}</div>
                 <div class="tip-value">${escapeHtml(formatValue(values[idx]))}</div>`, e.clientX, e.clientY);
    });
    hit.addEventListener('mouseleave', () => {
        cross.style.opacity = 0;
        dot.style.opacity = 0;
        hideTip();
    });
}

function renderHBarChart(el, items, { formatValue }) {
    if (!el || !items || !items.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const rowH = 46;
    const H = items.length * rowH + 8;
    const labelW = Math.min(170, Math.max(110, Math.round(W * 0.34)));
    const valueW = 74;
    const plotW = Math.max(40, W - labelW - valueW - 8);
    const max = Math.max(...items.map(i => i.value), 1);

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    items.forEach((item, i) => {
        const cy = 8 + i * rowH + rowH / 2;
        const barW = Math.max(item.value > 0 ? 4 : 0, (item.value / max) * plotW);
        const bx = labelW;
        const by = cy - 7;
        svg += `<text x="0" y="${cy - 1}" class="chart-row-label">${escapeHtml(truncate(item.label, 22))}</text>`;
        if (item.sub) svg += `<text x="0" y="${cy + 13}" class="chart-row-sub">${escapeHtml(item.sub)}</text>`;
        svg += `<rect x="${bx}" y="${cy - 7}" width="${plotW}" height="14" rx="4" class="chart-track"/>`;
        if (barW > 0) {
            const r = Math.min(4, barW / 2);
            svg += `<path class="chart-bar-h" d="M${bx},${by} L${bx + barW - r},${by} Q${bx + barW},${by} ${bx + barW},${by + r} L${bx + barW},${by + 14 - r} Q${bx + barW},${by + 14} ${bx + barW - r},${by + 14} L${bx},${by + 14} Z"/>`;
        }
        svg += `<text x="${bx + barW + 8}" y="${cy + 4}" class="chart-label">${escapeHtml(formatValue(item.value))}</text>`;
        svg += `<rect x="0" y="${8 + i * rowH}" width="${W}" height="${rowH}" fill="transparent" class="chart-hit" data-i="${i}"/>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;

    el.querySelectorAll('.chart-hit').forEach(hit => {
        const i = Number(hit.dataset.i);
        hit.addEventListener('mousemove', (e) => {
            showTip(`<div class="tip-title">${escapeHtml(items[i].label)}</div>
                     <div class="tip-value">${escapeHtml(formatValue(items[i].value))}</div>
                     ${items[i].sub ? `<div class="tip-sub">${escapeHtml(items[i].sub)}</div>` : ''}`, e.clientX, e.clientY);
        });
        hit.addEventListener('mouseleave', hideTip);
    });
}

function renderSegmentedBar(el, parts, { formatValue, emptyText }) {
    const total = parts.reduce((s, p) => s + p.value, 0);
    if (!total) {
        el.innerHTML = `<div class="empty-state">${escapeHtml(emptyText || 'Нет данных')}</div>`;
        return;
    }
    const W = Math.max(el.clientWidth, 280);
    const H = 14;
    const gap = 2;
    const usable = W - gap * (parts.length - 1);
    let x = 0;
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    const segs = [];
    parts.forEach((p, i) => {
        const w = Math.max(p.value > 0 ? 4 : 0, (p.value / total) * usable);
        segs.push({ ...p, x, w });
        svg += `<rect x="${x}" y="2" width="${Math.max(w - gap, 1)}" height="10" rx="5" fill="${p.color}" class="chart-seg" data-i="${i}"/>`;
        x += w;
    });
    svg += '</svg>';

    const legend = parts.map((p, i) => {
        const share = Math.round((p.value / total) * 100);
        return `<div class="legend-row">
            <span class="legend-swatch" style="background:${p.color}"></span>
            <span class="legend-name">${escapeHtml(p.label)}</span>
            <span class="legend-value">${escapeHtml(formatValue(p.value))}</span>
            <span class="legend-share">${share}%</span>
        </div>`;
    }).join('');

    el.innerHTML = svg + `<div class="legend">${legend}</div>`;

    el.querySelectorAll('.chart-seg').forEach(seg => {
        const i = Number(seg.dataset.i);
        const p = parts[i];
        seg.addEventListener('mousemove', (e) => {
            const share = Math.round((p.value / total) * 100);
            showTip(`<div class="tip-title">${escapeHtml(p.label)}</div>
                     <div class="tip-value">${escapeHtml(formatValue(p.value))} · ${share}%</div>
                     ${p.count ? `<div class="tip-sub">${p.count} ${plural(p.count, 'платёж', 'платежа', 'платежей')}</div>` : ''}`, e.clientX, e.clientY);
        });
        seg.addEventListener('mouseleave', hideTip);
    });
}
// ==================== ТРЕНЕРЫ ====================

async function loadTrainers() {
    try {
        const trainers = await api('/api/trainers');
        const list = document.getElementById('trainersList');
        if (!trainers.length) {
            list.innerHTML = '<p class="muted">Тренеры не найдены. Выполни node add_trainers.js</p>';
            return;
        }
        list.innerHTML = trainers.map(t => `
            <div class="trainer-card">
                <div class="trainer-emoji">${t.photo_url || '🏋️'}</div>
                <h3>${escapeHtml(t.name)}</h3>
                <div class="trainer-specialty">${escapeHtml(t.specialty || '')}</div>
                <div class="trainer-rating">⭐ ${Number(t.rating || 5).toFixed(1)}</div>
                <p class="trainer-desc">${escapeHtml(t.description || '')}</p>
                ${isClient() ? `<button class="btn btn-primary" onclick="openBooking(${t.id}, '${escapeHtml(t.name)}', '${escapeHtml(t.description || '')}')">Записаться</button>` : ''}
            </div>
        `).join('');

        if (isClient()) {
            await loadMyBookings();
        } else {
            await loadAllBookings();
        }
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openBooking(trainerId, name, desc) {
    document.getElementById('bookingModalBody').innerHTML = `
        <h2>Запись к тренеру</h2>
        <p class="muted modal-sub">${name}</p>
        <p class="trainer-desc" style="margin-bottom:16px;">${desc}</p>
        <form id="bookingForm">
            <div class="form-group">
                <label>Дата *</label>
                <input type="date" id="bookingDate" required min="${todayStr()}">
            </div>
            <div class="form-group">
                <label>Время начала *</label>
                <input type="time" id="bookingTime" required value="18:00">
            </div>
            <div class="form-group">
                <label>Время окончания</label>
                <input type="time" id="bookingEndTime" value="19:00">
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">Записаться</button>
                <button type="button" class="btn btn-ghost" onclick="closeBookingModal()">Отмена</button>
            </div>
        </form>
    `;
    document.getElementById('bookingModal').style.display = 'flex';

    document.getElementById('bookingForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/bookings', {
                method: 'POST',
                body: {
                    trainer_id: trainerId,
                    booking_date: document.getElementById('bookingDate').value,
                    start_time: document.getElementById('bookingTime').value,
                    end_time: document.getElementById('bookingEndTime').value
                }
            });
            showNotification('Вы записаны на тренировку! 💪', 'success');
            closeBookingModal();
            await loadTrainers();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

function closeBookingModal() {
    document.getElementById('bookingModal').style.display = 'none';
}

async function loadMyBookings() {
    const block = document.getElementById('myBookingsBlock');
    if (!block) return;
    block.style.display = '';
    const body = document.getElementById('myBookingsBody');
    const bookings = await api('/api/my-bookings');
    body.innerHTML = bookings.length
        ? bookings.map(b => `
            <tr>
                <td>${fmtDate(b.booking_date)}</td>
                <td>${b.start_time}${b.end_time ? '–' + b.end_time : ''}</td>
                <td>${b.trainer_emoji || ''} ${escapeHtml(b.trainer_name)}</td>
            </tr>
        `).join('')
        : '<tr><td colspan="3" class="table-empty">Вы ещё не записаны</td></tr>';
}

async function loadAllBookings() {
    const block = document.getElementById('allBookingsBlock');
    if (!block) return;
    block.style.display = '';
    const body = document.getElementById('allBookingsBody');
    const bookings = await api('/api/bookings');
    body.innerHTML = bookings.length
        ? bookings.map(b => `
            <tr>
                <td>${fmtDate(b.booking_date)}</td>
                <td>${b.start_time}${b.end_time ? '–' + b.end_time : ''}</td>
                <td>${escapeHtml(b.trainer_name)}</td>
                <td>${escapeHtml(b.client_name)}</td>
                <td><button class="btn btn-danger btn-sm" onclick="deleteBooking(${b.id})">Удалить</button></td>
            </tr>
        `).join('')
        : '<tr><td colspan="5" class="table-empty">Записей пока нет</td></tr>';
}

async function deleteBooking(id) {
    if (!confirm('Удалить запись?')) return;
    try {
        await api(`/api/bookings/${id}`, { method: 'DELETE' });
        showNotification('Запись удалена', 'success');
        await loadTrainers();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}