const sqlite3 = require('sqlite3');
const db = new sqlite3.Database('fitnessclubs.db');

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS trainers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    specialty TEXT,
    description TEXT,
    photo_url TEXT,
    rating REAL DEFAULT 5.0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS bookings (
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
  )`);

  const trainers = [
    ['Кудрявцев Дмитрий', 'Силовые тренировки', 'Ест блины без сгущёнки. Называет это "чистым углеводным циклом". Мы не спорим.', '🥞', 4.9],
    ['Торгонский Алексей', 'Кроссфит', 'Жмёт 3 вагона поезда. Однажды подтолкнул электричку, и она пришла раньше расписания.', '🚂', 5.0],
    ['Мулюков Альберт', 'Йога и растяжка', 'Садится на шпагат в лифте. Соседи думают, что он упал. Он нет.', '🧘', 4.8],
    ['Прказчиков Тимур', 'Бокс', 'Бьёт по груше так, что та просит отпуск. Груша уже третья за месяц.', '🥊', 4.7],
    ['Казаков Данил', 'Плавание', 'Плывёт быстрее, чем твои проблемы. Рекомендует холодный душ "для бодрости".', '🏊', 4.9],
    ['Кабанов Максим', 'Тяжёлая атлетика', 'Поднимает штангу тяжелее себя. Физики в шоке, штанга в восторге.', '🏋️', 4.8],
    ['Чечёткин Антон', 'Функциональный тренинг', 'Есть моноколесо. Катается между подходами. Однажды доехал до дома клиента.', '🛞', 5.0]
  ];

  const stmt = db.prepare(`INSERT INTO trainers (name, specialty, description, photo_url, rating) VALUES (?, ?, ?, ?, ?)`);
  trainers.forEach(t => stmt.run(...t));
  stmt.finalize(() => {
    console.log('✅ Таблицы созданы, 7 тренеров добавлены!');
    db.close();
  });
});