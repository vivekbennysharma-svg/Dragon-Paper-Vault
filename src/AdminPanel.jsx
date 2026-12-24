import React, { useState } from 'react';
import axios from 'axios';

const API = '/api/admin';
const box = {
  padding: '10px', borderRadius: '6px', border: '1px solid var(--border)',
  background: 'var(--bg)', color: 'var(--text-h)'
};

export default function AdminPanel() {
  const [key, setKey] = useState(sessionStorage.getItem('adminKey') || '');
  const [items, setItems] = useState(null); // null = locked
  const [msg, setMsg] = useState('');

  const auth = () => ({ headers: { 'x-admin-key': key } });

  const load = async () => {
    try {
      const res = await axios.get(`${API}/pending`, auth());
      sessionStorage.setItem('adminKey', key);
      setItems(res.data); setMsg('');
    } catch (e) {
      setItems(null); sessionStorage.removeItem('adminKey');
      setMsg(e.response?.status === 401 ? 'Wrong password.' : 'Could not load the queue.');
    }
  };

  const edit = (id, field, value) =>
    setItems(items.map(i => (i.id === id ? { ...i, [field]: value } : i)));

  const preview = async (item) => {
    const w = window.open('', '_blank'); // open first so popup blockers allow it
    try {
      const res = await axios.get(`${API}/pending/${item.id}/file`, { ...auth(), responseType: 'blob' });
      w.location = URL.createObjectURL(res.data);
    } catch (e) { w.close(); setMsg('Preview failed.'); }
  };

  const approve = async (item) => {
    try {
      const { subject, school, className, year, fileName } = item;
      await axios.post(`${API}/approve/${item.id}`, { subject, school, className, year, fileName }, auth());
      setItems(items.filter(i => i.id !== item.id)); setMsg('Approved ✔');
    } catch (e) { setMsg(e.response?.data?.error || e.message); }
  };

  const reject = async (item) => {
    if (!window.confirm(`Permanently delete "${item.fileName}"?`)) return;
    try {
      await axios.delete(`${API}/reject/${item.id}`, auth());
      setItems(items.filter(i => i.id !== item.id)); setMsg('Rejected ✔');
    } catch (e) { setMsg(e.response?.data?.error || e.message); }
  };

  if (items === null) {
    return (
      <div style={{ maxWidth: 360, margin: '80px auto', fontFamily: 'system-ui, sans-serif' }}>
        <h2 style={{ color: 'var(--text-h)' }}>🐉 Admin login</h2>
        <input type="password" placeholder="Admin password" value={key}
          onChange={e => setKey(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()}
          style={{ ...box, width: '100%', boxSizing: 'border-box' }} />
        <button onClick={load} style={{ ...box, marginTop: 12, width: '100%', background: '#2563eb', color: '#fff', cursor: 'pointer' }}>Unlock</button>
        {msg && <p style={{ color: '#b91c1c' }}>{msg}</p>}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 900, margin: '40px auto', padding: '0 20px', fontFamily: 'system-ui, sans-serif' }}>
      <h2 style={{ color: 'var(--text-h)' }}>🐉 Review queue ({items.length})</h2>
      {msg && <p style={{ color: '#047857', fontWeight: 'bold' }}>{msg}</p>}
      {items.length === 0 && <p>Nothing waiting. 🎉</p>}
      {items.map(item => (
        <div key={item.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 16, marginBottom: 16, background: 'var(--code-bg)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {['subject', 'school', 'className', 'year', 'fileName'].map(f => (
              <label key={f} style={{ fontSize: 12, fontWeight: 'bold', gridColumn: f === 'fileName' ? 'span 2' : 'auto', color: 'var(--text-h)' }}>
                {f.toUpperCase()}
                <input value={item[f]} onChange={e => edit(item.id, f, e.target.value)}
                  style={{ ...box, width: '100%', boxSizing: 'border-box', marginTop: 4 }} />
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => preview(item)} style={{ ...box, cursor: 'pointer' }}>👁 Preview</button>
            <button onClick={() => approve(item)} style={{ ...box, background: '#10b981', color: '#fff', cursor: 'pointer' }}>✔ Approve</button>
            <button onClick={() => reject(item)} style={{ ...box, background: '#ef4444', color: '#fff', cursor: 'pointer' }}>✖ Reject</button>
          </div>
        </div>
      ))}
    </div>
  );
}
