const sqlite3 = require('sqlite3');
const d = new sqlite3.Database('fitnessclubs.db');
d.all("PRAGMA table_info(users)", (e, rows) => {
  if (e) return console.log('Ошибка:', e.message);
  console.log('Колонки таблицы users:');
  rows.forEach(r => console.log('  -', r.name, '(' + r.type + ')'));
  d.close();
});