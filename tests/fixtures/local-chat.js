import { DatabaseSync } from 'node:sqlite';

// 仅测试用。保留生产查询的筛选、排序、分组、分页和参数绑定，替换方言函数。
export function createLocalChat(messages) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE messages (id TEXT PRIMARY KEY, json_data TEXT, updated_at TEXT)');
  db.function('JSON_UNQUOTE', value => value);
  db.function('attachment_names', doc => JSON.parse(doc).attachments?.map(a => a.name).join(' ') || '');
  db.function('CONCAT_WS', {varargs:true}, (sep,...values) => values.join(sep));
  db.function('LOCATE', (term,value) => value.indexOf(term)+1);
  const insert = db.prepare('INSERT INTO messages VALUES (?,?,?)');
  for(const m of messages) insert.run(m.id, JSON.stringify(m),m.timestamp);
  return {
    close:()=>db.close(),
    async query(sql,params) {
      const local = sql.replaceAll('BINARY ','')
        .replace("JSON_UNQUOTE(JSON_EXTRACT(json_data,'$.attachments[*].name'))","attachment_names(json_data)")
        .replace(/DATE_FORMAT\(DATE_ADD\(.*? ELSE '' END AS business_day/,
          "date(json_extract(json_data,'$.timestamp'),'+8 hours') ELSE '' END AS business_day");
      return [db.prepare(local).all(...params)];
    }
  };
}
