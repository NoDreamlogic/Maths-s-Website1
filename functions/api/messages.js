/**
 * Cloudflare Pages Function: /api/messages
 * 署名留言板的读写接口（与站点同域，避开 workers.dev）。
 *
 * 部署前提（在 Cloudflare Pages 项目里做一次）：
 *   Settings → Bindings → Add → D1 database
 *   Variable name: DB
 *   D1 database : d1-comments-api
 *
 * 表结构沿用原 Worker 的数据库：
 *   messages(id INTEGER PRIMARY KEY AUTOINCREMENT,
 *            name TEXT NOT NULL,
 *            message TEXT NOT NULL,
 *            created_at DATETIME DEFAULT CURRENT_TIMESTAMP)
 */

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

export async function onRequestGet(context) {
  const db = context.env.DB;
  if (!db) return json({ error: '留言板数据库未绑定（Pages 里缺少 D1 绑定 DB）' }, 500);

  try {
    const { results } = await db
      .prepare('SELECT id, name, message, created_at FROM messages ORDER BY created_at DESC')
      .all();
    return json(results);
  } catch (err) {
    console.error('读取留言失败', err);
    return json({ error: '读取留言失败' }, 500);
  }
}

export async function onRequestPost(context) {
  const db = context.env.DB;
  if (!db) return json({ error: '留言板数据库未绑定（Pages 里缺少 D1 绑定 DB）' }, 500);

  let data = {};
  try {
    data = await context.request.json();
  } catch (err) {
    return json({ error: '请求内容不是有效的 JSON' }, 400);
  }

  const name = String((data && data.name) || '').trim();
  const message = String((data && data.message) || '').trim();

  if (!name || !message) {
    return json({ error: '署名和留言内容不能为空' }, 400);
  }
  if (name.length > 20) {
    return json({ error: '署名不能超过 20 个字' }, 400);
  }
  if (message.length > 500) {
    return json({ error: '留言不能超过 500 个字' }, 400);
  }

  try {
    const result = await db
      .prepare('INSERT INTO messages (name, message) VALUES (?, ?)')
      .bind(name, message)
      .run();
    return json({ success: true, id: result.meta ? result.meta.last_row_id : null }, 201);
  } catch (err) {
    console.error('写入留言失败', err);
    return json({ error: '留言保存失败' }, 500);
  }
}
