import axios from 'axios';

const { GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, SITE_URL } = process.env;
const BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents`;
const headers = { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' };

export const handler = async () => {
  let dirs = [];
  try {
    dirs = (await axios.get(`${BASE}/pending`, { headers })).data.filter(d => d.type === 'dir');
  } catch (e) {
    if (e.response?.status !== 404) throw e;
  }

  const metas = await Promise.all(dirs.map(async (d) => {
    try {
      const r = await axios.get(`${BASE}/pending/${d.name}/meta.json`, { headers });
      return JSON.parse(Buffer.from(r.data.content, 'base64').toString('utf8'));
    } catch { return null; }
  }));

  const valid = metas.filter(Boolean);
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const newToday = valid.filter(m => new Date(m.submittedAt).getTime() >= since).length;
  const waiting = valid.length;

  if (waiting === 0) return { statusCode: 200, body: 'Queue empty, nothing sent.' };

  const text = `🐉 Dragon Paper Vault\n📥 ${newToday} new in the last 24h\n⏳ ${waiting} waiting for review\n${SITE_URL ? SITE_URL + '/#admin' : ''}`;
  await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    chat_id: TELEGRAM_CHAT_ID, text
  });
  return { statusCode: 200, body: 'Digest sent.' };
};
