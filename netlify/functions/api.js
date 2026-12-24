import express from 'express';
import axios from 'axios';
import cors from 'cors';
import serverless from 'serverless-http';
import crypto from 'crypto';

const app = express();
app.use(cors());

// Increase payload parsing limit to handle files converted to base64 or JSON text
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const BASE_URL = `https://api.github.com/repos/${OWNER}/${REPO}/contents`;

const headers = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json"
};

const sanitize = (str) => String(str).trim().replace(/[^a-zA-Z0-9-_ ]/g,'').replace(/\s+/g,'_');

const sanitizeFile = (name) => 
    String(name).trim().replace(/[^a-zA-Z0-9-_. ]/g, '').replace(/ /g, '_').replace(/\.{2,}/g, '.');

const extOf = (name) => {
    const i = name.lastIndexOf('.');
    return i === -1 ? '':name.slice(i).toLowerCase();
};

const isSafePath = (p) =>
    typeof p === 'string' && p.length > 0 && !p.includes('..') && !p.startsWith('/') && !p.includes('\\');

// Validate base64 string
const isValidBase64 = (str) => {
    try {
        return Buffer.from(str, 'base64').toString('base64') === str;
    } catch (err) {
        return false;
    }
};

// MIME type mapping
const mimeTypes = {
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.txt': 'text/plain',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

const ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.txt', '.xlsx', '.xls', '.ppt', '.pptx'];
const MAX_BYTES = 4 * 1024 * 1024;   // Netlify caps request/response bodies at ~6 MB incl. base64 overhead
const MAX_PENDING = 100;
const ID_RE = /^\d+-[a-f0-9]{6}$/;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const requireAdmin = (req, res, next) => {
    const given = req.get('x-admin-key') || '';
    if (!ADMIN_PASSWORD || !crypto.timingSafeEqual(sha(given), sha(ADMIN_PASSWORD))) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
};

// GitHub can 409 when two writes hit the repo at once, so retry briefly
const putWithRetry = async (url, body, tries = 3) => {
    for (let i = 0; i < tries; i++) {
        try { return await axios.put(url, body, { headers }); }
        catch (e) {
            if (e.response?.status !== 409 || i === tries - 1) throw e;
            await new Promise(r => setTimeout(r, 400 * (i + 1)));
        }
    }
};

const readMeta = async (id) => {
    const r = await axios.get(`${BASE_URL}/pending/${id}/meta.json`, { headers });
    return JSON.parse(Buffer.from(r.data.content, 'base64').toString('utf8'));
};

// raw media type: the default JSON response returns empty content for files over 1 MB
const readPendingBuffer = async (id, fileName) => {
    const r = await axios.get(`${BASE_URL}/pending/${id}/${fileName}`, {
        headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
        responseType: 'arraybuffer'
    });
    return Buffer.from(r.data);
};

const deletePending = async (id) => {
    const files = (await axios.get(`${BASE_URL}/pending/${id}`, { headers })).data;
    for (const f of files) { // sequential on purpose
        await axios.delete(`${BASE_URL}/pending/${id}/${f.name}`, {
            headers, data: { message: `Remove pending ${id}`, sha: f.sha }
        });
    }
};

// 1. FIXED UPLOAD ROUTE FOR SERVERLESS
app.post('/api/upload', async (req, res) => {
    try {
        const { subject, school, className, year, fileName, fileData } = req.body || {};

        if (!subject || !school || !className || !year || !fileName || !fileData) {
            return res.status(400).json({ error: "Missing required form fields or file details." });
        }

        const safeName = sanitizeFile(fileName);
        if (!ALLOWED_EXT.includes(extOf(safeName))) {
            return res.status(400).json({ error: `File type not allowed. Allowed types: ${ALLOWED_EXT.join(', ')}` });
        }
        if (fileData.length * 0.75 > MAX_BYTES) {
            return res.status(413).json({ error: 'File too large (max 4 MB).' });
        }
        if (!isValidBase64(fileData)) {
            return res.status(400).json({ error: "Invalid file data encoding. Expected base64." });
        }

        // Stop someone flooding the queue
        let count = 0;
        try {
            count = (await axios.get(`${BASE_URL}/pending`, { headers })).data.length;
        } catch (e) { if (e.response?.status !== 404) throw e; }
        if (count >= MAX_PENDING) {
            return res.status(429).json({ error: 'Review queue is full, please try again later.' });
        }

        const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const meta = { subject, school, className, year, fileName: safeName, submittedAt: new Date().toISOString() };

        await putWithRetry(`${BASE_URL}/pending/${id}/${safeName}`,
            { message: `Pending: ${safeName}`, content: fileData });
        await putWithRetry(`${BASE_URL}/pending/${id}/meta.json`,
            { message: `Pending meta: ${id}`, content: Buffer.from(JSON.stringify(meta)).toString('base64') });

        res.status(200).json({ message: 'Thanks! Your paper is awaiting review.' });
    } catch (error) {
        console.error('Upload error:', error.response?.data || error.message);
        res.status(500).json({ error: error.response?.data?.message || error.message });
    }
});

// 2. FIXED NAVIGATION ROUTE FOR SERVERLESS
app.get('/api/navigation', async (req, res) => {
    const reqPath = req.query.path || '';
    if (reqPath && !isSafePath(reqPath)) return res.status(400).json({ error: 'Bad path' });
    const targetFolder = reqPath ? `schools/${reqPath}` : 'schools';
    try {
        const response = await axios.get(`${BASE_URL}/${targetFolder}`, { headers });
        const items = response.data.map(item => ({
            name: item.name.replace(/_/g, ' '),
            rawName: item.name,
            type: item.type
            // downloadUrl removed: unused, and on a private repo it embeds a token
        }));
        res.status(200).json(items);
    } catch (error) {
        if (error.response && error.response.status === 404) {
            return res.status(200).json([]);
        }
        console.error('Navigation error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// 3. DOWNLOAD ROUTE (Serverless Binary Fixed)
app.get('/api/download', async (req, res) => {
  try {
    const { filepath } = req.query;

    if (!isSafePath(filepath)) {
      return res.status(400).json({ error: 'Missing or invalid filepath parameter.' });
    }

    const targetPath = `schools/${filepath}`;

    const meta = await axios.get(`${BASE_URL}/${targetPath}`, { headers });
    if (Array.isArray(meta.data)) return res.status(404).json({ error: 'File not found.' });
    const { name: fileName, download_url } = meta.data;

    const fileExt = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
    const contentType = mimeTypes[fileExt] || 'application/octet-stream';

    const fileRes = await axios.get(download_url, {
      headers,
      responseType: 'arraybuffer'
    });

    res.set({
      'Content-Disposition': `inline; filename="${fileName}"`,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache'
    });
    return res.status(200).send(Buffer.from(fileRes.data));
  } catch (error) {
    if (error.response?.status === 404) {
      return res.status(404).json({ error: 'File not found.' });
    }
    console.error('Download error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// LIST the queue
app.get('/api/admin/pending', requireAdmin, async (req, res) => {
    try {
        let dirs = [];
        try {
            dirs = (await axios.get(`${BASE_URL}/pending`, { headers })).data.filter(d => d.type === 'dir');
        } catch (e) { if (e.response?.status !== 404) throw e; }

        const items = await Promise.all(dirs.map(async (d) => {
            try { return { id: d.name, ...(await readMeta(d.name)) }; } catch { return null; }
        }));
        res.json(items.filter(Boolean).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)));
    } catch (error) {
        res.status(500).json({ error: error.response?.data?.message || error.message });
    }
});

// PREVIEW (binary, same pattern as your download route)
app.get('/api/admin/pending/:id/file', requireAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad id' });
        const meta = await readMeta(id);
        const buf = await readPendingBuffer(id, meta.fileName);
        res.set({
            'Content-Type': mimeTypes[extOf(meta.fileName)] || 'application/octet-stream',
            'Content-Disposition': `inline; filename="${meta.fileName}"`,
            'Cache-Control': 'no-store'
        });
        return res.status(200).send(buf);
    } catch (error) {
        res.status(500).json({ error: error.response?.data?.message || error.message });
    }
});

// APPROVE (with your edits) -> moves into schools/...
app.post('/api/admin/approve/:id', requireAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad id' });
        const meta = await readMeta(id);
        const b = req.body || {};
        const subject = b.subject || meta.subject;
        const school = b.school || meta.school;
        const className = b.className || meta.className;
        const year = b.year || meta.year;
        const safeName = sanitizeFile(b.fileName || meta.fileName);
        if (!ALLOWED_EXT.includes(extOf(safeName))) {
            return res.status(400).json({ error: 'Invalid file name or extension.' });
        }

        const content = (await readPendingBuffer(id, meta.fileName)).toString('base64');
        const target = `schools/${sanitize(subject)}/${sanitize(school)}/${sanitize(className)}/${sanitize(year)}/${safeName}`;
        await putWithRetry(`${BASE_URL}/${target}`, { message: `Approved: ${safeName}`, content });
        await deletePending(id);
        res.json({ message: 'Approved and filed.' });
    } catch (error) {
        if (error.response?.status === 422) {
            return res.status(409).json({ error: 'A file with that name already exists in that folder. Rename it and approve again.' });
        }
        res.status(500).json({ error: error.response?.data?.message || error.message });
    }
});

// REJECT -> deleted
app.delete('/api/admin/reject/:id', requireAdmin, async (req, res) => {
    try {
        if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'Bad id' });
        await deletePending(req.params.id);
        res.json({ message: 'Rejected and deleted.' });
    } catch (error) {
        res.status(500).json({ error: error.response?.data?.message || error.message });
    }
});
export const handler = serverless(app, {binary: true});
