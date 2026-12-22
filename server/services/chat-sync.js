// 所有查询先限定已授权的频道。旧客户端继续使用原来的 /messages。
const channel = "JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.channelId'))";
const author = "JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.userId'))";
const stamp = "JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.timestamp'))";
const searchText = "LOWER(CONCAT_WS(' ',JSON_UNQUOTE(JSON_EXTRACT(json_data,'$.content')),JSON_UNQUOTE(JSON_EXTRACT(json_data,'$.userName')),JSON_UNQUOTE(JSON_EXTRACT(json_data,'$.attachments[*].name'))))";
const limit = 50;
const invalid = () => Object.assign(new Error('无效的消息查询条件'), {statusCode:400});

export async function queryChat(pool,user,visible,query) {
  const ids = [...new Set(visible.map(c=>c.id))];
  const {sync,channelId,q='',before,after} = query;
  if (!['summary','page','search'].includes(sync) || typeof q !== 'string' || q.length>120) throw invalid();
  const marks = ids.map(()=>'?').join(',');
  if (sync === 'summary') {
    if (!ids.length) return {channels:[],days:{}};
    // 每个会话仅返回统计数据。日期分桶仅保留最近七天，历史消息合并为一组。
    const cutoff = new Date(Date.now()-7*86400000).toISOString();
    const readAt = ids.flatMap(id=>{
      const value=user.lastReadMap?.[id];
      return [id,typeof value==='string'?value:''];
    });
    const [rows] = await pool.query(`
      SELECT channel_id, business_day, COUNT(*) AS total, MAX(sent) AS latest,
        MAX(changed) AS modified,
        SUM(CASE WHEN sender <> ? AND sent > (CASE channel_id ${ids.map(()=>'WHEN ? THEN ?').join(' ')} ELSE '' END)
          THEN 1 ELSE 0 END) AS unread
      FROM (SELECT ${channel} AS channel_id, ${stamp} AS sent, ${author} AS sender, updated_at AS changed,
        CASE WHEN ${stamp} >= ? THEN DATE_FORMAT(DATE_ADD(STR_TO_DATE(LEFT(${stamp},19),'%Y-%m-%dT%H:%i:%s'), INTERVAL 8 HOUR),'%Y-%m-%d') ELSE '' END AS business_day
        FROM messages WHERE BINARY ${channel} IN (${marks})) AS inbox
      GROUP BY channel_id,business_day`,[user.id,...readAt,cutoff,...ids]);
    const byChannel = new Map(), days = {};
    for (const row of rows) {
      const id = row.channel_id;
      const entry = byChannel.get(id) || {id,total:0,unread:0,latest:'',modified:0};
      entry.total+=Number(row.total);
      entry.unread+=Number(row.unread);
      if (row.latest>entry.latest) entry.latest=row.latest;
      entry.modified=Math.max(entry.modified,Date.parse(row.modified)||0);
      byChannel.set(id,entry);
      if (row.business_day) days[row.business_day]=(days[row.business_day]||0)+Number(row.total);
    }
    return {channels:[...byChannel.values()],days};
  }
  const term = q.trim().toLowerCase();
  if (sync==='search') {
    if (!ids.length || !term) return [];
    const [rows] = await pool.query(`SELECT DISTINCT ${channel} AS channel_id FROM messages
      WHERE BINARY ${channel} IN (${marks}) AND LOCATE(?,${searchText})>0`,[...ids,term]);
    return rows.map(row=>row.channel_id);
  }
  if (!ids.includes(channelId)) throw Object.assign(new Error('无权访问该会话'),{statusCode:403});
  if (before && after) throw invalid();
  const params = [channelId];
  let where = 'BINARY '+channel+' = ?';
  if (term) {
    where+=' AND LOCATE(?, '+searchText+')>0';
    params.push(term);
  }
  // 同一毫秒可有多条消息，二元游标避免漏读或重复读取。
  const cursor = before || after;
  if (cursor) {
    let pair;
    try { pair=JSON.parse(cursor); } catch { throw invalid(); }
    if (!Array.isArray(pair) || pair.length!==2 || pair.some(v=>typeof v!=='string'||!v||v.length>255)) throw invalid();
    where+=' AND ('+stamp+',id) '+(after?'>':'<')+' (?,?)';
    params.push(...pair);
  }
  const [rows] = await pool.query(`SELECT json_data FROM messages WHERE ${where}
    ORDER BY ${stamp} DESC,id DESC LIMIT ${limit+1}`,params);
  const items = rows.slice(0,limit).map(row=>typeof row.json_data==='string'?JSON.parse(row.json_data):row.json_data).reverse();
  return {items,more:rows.length>limit};
}
