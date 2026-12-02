import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { API, usePiAuth } from './hooks/usePiAuth.js';

const categories = ['Visit summary', 'Diagnosis', 'Medication', 'Allergy', 'Lab result', 'Imaging', 'Vaccination', 'Other'];

async function api(token, path, options = {}) {
  const isMultipart = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { ...(options.body && !isMultipart ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}`, ...options.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

function messageFor(code) {
  const messages = {
    database_unavailable: 'The LockA service database is not configured yet.',
    email_login_unavailable: 'Email sign-in is not configured yet. Use Pi sign-in or contact the LockA administrator.',
    code_recently_sent: 'Wait one minute before requesting another code.',
    invalid_or_expired_code: 'That code is incorrect or expired. Request a new code and try again.',
    admin_required: 'This action is restricted to approved LockA administrators.',
    approved_provider_required: 'Provider access is available after LockA approves your application.',
    write_consent_required: 'The patient has not approved write access for this record category.',
    read_consent_required: 'The patient has not approved access to this record category.',
    patient_code_invalid_or_expired: 'That patient code has expired. Ask them to generate a new one.',
    file_too_large: 'The report is larger than the 15 MB upload limit.',
    unsupported_or_invalid_file: 'Choose a valid PDF, JPG, or PNG report.',
    malware_detected: 'The upload was rejected because the virus scanner detected a threat.',
    virus_scanner_unavailable: 'The report could not be scanned. Please try again later.',
    invalid_report_metadata: 'Check the report type, tags, and details, then try again.',
    report_file_required: 'Choose a report file to upload.',
    select_a_report_file: 'Choose a report file to upload.',
  };
  return messages[code] || code.replaceAll('_', ' ');
}

function Card({ title, children, action }) {
  return <section className="glass rounded-2xl p-5 sm:p-6"><div className="flex items-center justify-between gap-3 mb-4"><h2 className="text-lg font-semibold text-white">{title}</h2>{action}</div>{children}</section>;
}

function Field({ label, ...props }) {
  return <label className="block text-sm text-slate-300">{label}<input {...props} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-500" /></label>;
}

function QrImage({ value }) {
  const [src, setSrc] = useState('');
  useEffect(() => { QRCode.toDataURL(value, { width: 220, margin: 2, color: { dark: '#07101d', light: '#ffffff' } }).then(setSrc).catch(() => setSrc('')); }, [value]);
  return src ? <img src={src} alt="Temporary patient sharing QR code" className="mx-auto mt-3 h-44 w-44 rounded-lg bg-white p-2"/> : <p className="mt-3 text-xs text-slate-500">Creating QR code…</p>;
}

export default function App() {
  const auth = usePiAuth();
  const { disconnect } = auth;
  const [profile, setProfile] = useState(null);
  const [page, setPage] = useState('home');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const token = auth.token;

  const run = useCallback(async (fn) => {
    setBusy(true); setProblem(''); setNotice('');
    try { await fn(); }
    catch (error) { setProblem(messageFor(error.message || 'request_failed')); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => {
    if (!token) { setProfile(null); return; }
    api(token, '/v1/auth/me').then((result) => setProfile(result.user)).catch((error) => {
      setProblem(messageFor(error.message)); disconnect();
    });
  }, [token, disconnect]);

  async function emailLogin() {
    await auth.verifyEmailCode(email, code);
    setCode('');
  }

  const isProvider = profile?.providerStatus === 'approved';
  const isAdmin = profile?.isAdmin || profile?.role === 'admin';
  const nav = [
    ['home', 'Overview'], ['records', 'Medical records'], ['access', 'Access approvals'],
    ['provider', 'Healthcare provider'], ...(isAdmin ? [['admin', 'Admin']] : []),
  ];

  return <div className="min-h-screen" style={{ background: 'radial-gradient(ellipse at top,#102746 0%,#07101d 50%,#050810 100%)' }}>
    <header className="glass-bright sticky top-0 z-30 border-b border-blue-900/30">
      <div className="max-w-6xl mx-auto flex min-h-16 items-center justify-between gap-4 px-4">
        <div className="flex items-center gap-3"><img src="/locka-logo.png" alt="" className="h-10 w-10 rounded-xl bg-white p-1"/><div className="font-bold text-white">Lock<span className="gradient-text">A</span><div className="text-[10px] font-medium uppercase tracking-widest text-slate-500">Medical Passport · Pi Network</div></div></div>
        {token && <div className="flex items-center gap-2"><span className="hidden sm:block max-w-48 truncate text-xs text-slate-400">{profile?.username ? `@${profile.username}` : profile?.email || 'Pi account'}</span><button className="btn-secondary rounded-lg px-3 py-2 text-xs" onClick={auth.disconnect}>Sign out</button></div>}
      </div>
    </header>

    <main className="max-w-6xl mx-auto px-4 py-8">
      {(problem || auth.error) && <div role="alert" className="mb-5 rounded-xl border border-rose-800/70 bg-rose-950/50 px-4 py-3 text-sm text-rose-200">{problem || auth.error}</div>}
      {notice && <div role="status" className="mb-5 rounded-xl border border-emerald-800/70 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-200">{notice}</div>}
      {!token ? <section className="mx-auto grid max-w-4xl gap-6 py-8 md:grid-cols-2">
        <div className="self-center"><div className="mb-3 inline-flex rounded-full border border-cyan-800 bg-cyan-950/60 px-3 py-1 text-xs text-cyan-200">Private records · patient controlled</div><h1 className="text-4xl font-bold leading-tight text-white">Your health history, <span className="gradient-text">under your control.</span></h1><p className="mt-4 max-w-lg text-slate-400">Store encrypted medical records and decide which approved healthcare providers can read or amend them.</p><p className="mt-5 text-xs leading-5 text-slate-500">Record contents are encrypted before storage. Keep your sign-in account secure and approve only providers you recognize.</p></div>
        <Card title="Sign in to LockA"><div className="space-y-4">
          <button disabled={auth.isConnecting} onClick={auth.connect} className="btn-primary w-full rounded-lg px-4 py-3">{auth.isConnecting ? 'Signing in…' : 'Continue with Pi'}</button>
          <div className="flex items-center gap-3 text-xs text-slate-600"><span className="h-px flex-1 bg-slate-800"/>OR EMAIL CODE<span className="h-px flex-1 bg-slate-800"/></div>
          <Field label="Email address" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          {!codeSent ? <button disabled={busy || !email} onClick={() => run(async () => { await auth.sendEmailCode(email); setCodeSent(true); setNotice('Sign-in code sent. It expires in five minutes.'); })} className="btn-secondary w-full rounded-lg px-4 py-2.5">Email me a sign-in code</button> : <><Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="000000"/><button disabled={busy || code.length !== 6} onClick={() => run(emailLogin)} className="btn-primary w-full rounded-lg px-4 py-2.5">Verify code and sign in</button></>}
          <p className="text-xs leading-5 text-slate-500">Pi sign-in is recommended. Email codes are single use and expire after five minutes.</p>
        </div></Card>
      </section> : <>
        <nav className="mb-6 flex flex-wrap gap-2">{nav.map(([id, label]) => <button key={id} onClick={() => setPage(id)} className={`rounded-lg px-3 py-2 text-sm ${page === id ? 'bg-blue-600 text-white' : 'bg-slate-900/80 text-slate-400 hover:text-white'}`}>{label}</button>)}</nav>
        {page === 'home' && <Home profile={profile} token={token} run={run} setNotice={setNotice} setProblem={setProblem} isProvider={isProvider} />}
        {page === 'provider' && <Provider profile={profile} token={token} run={run} setNotice={setNotice} />}
        {page === 'access' && <Access token={token} profile={profile} run={run} setNotice={setNotice} />}
        {page === 'records' && <Records token={token} profile={profile} run={run} setNotice={setNotice} />}
        {page === 'admin' && isAdmin && <Admin token={token} run={run} setNotice={setNotice} />}
      </>}
      <footer className="mt-10 border-t border-slate-800/70 pt-5 text-xs text-slate-600">LockA is a secure record sharing tool. It does not provide medical advice. Automated Pi tips are paused until Pi supports the required Mainnet payout flow.</footer>
    </main>
  </div>;
}

function Home({ profile, token, run, setNotice, isProvider }) {
  const [notifications, setNotifications] = useState([]);
  const [patientCode, setPatientCode] = useState('');
  const [linkEmail, setLinkEmail] = useState('');
  const [linkCode, setLinkCode] = useState('');
  const [linkSent, setLinkSent] = useState(false);
  useEffect(() => { api(token, '/v1/notifications').then((r) => setNotifications(r.notifications)).catch(() => {}); }, [token]);
  async function makeCode() {
    const result = await api(token, '/v1/patient/discovery-token', { method: 'POST' });
    setPatientCode(result.format);
    setNotice('Patient sharing code created. It expires in five minutes.');
  }
  return <div className="grid gap-5 lg:grid-cols-[1.2fr_.8fr]">
    <div className="space-y-5"><Card title={`Welcome${profile?.username ? `, @${profile.username}` : ''}`}><p className="text-sm text-slate-400">{profile?.email || (profile?.piUid ? 'Signed in with Pi Network' : 'Signed in with email')} · {profile?.role || 'patient'} account</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-slate-950/50 p-4"><div className="text-sm font-semibold text-white">Patient records</div><p className="mt-1 text-xs leading-5 text-slate-500">Share a temporary code with a provider to start a permission request.</p><button onClick={() => run(makeCode)} className="btn-primary mt-3 rounded-lg px-3 py-2 text-xs">Create patient sharing code</button>{patientCode && <><QrImage value={patientCode}/><div className="mt-3 break-all rounded-lg border border-cyan-900 bg-cyan-950/30 p-3 font-mono text-xs text-cyan-100">{patientCode}</div></>}</div><div className="rounded-xl bg-slate-950/50 p-4"><div className="text-sm font-semibold text-white">Healthcare provider</div><p className="mt-1 text-xs leading-5 text-slate-500">Providers need an approved institutional profile before requesting access.</p><div className="mt-3 text-xs text-slate-300">Status: <span className="capitalize">{profile?.providerStatus || 'not applied'}</span>{isProvider && ' · approved'}</div></div></div></Card>
      <Card title="Record sharing tips"><ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-slate-400"><li>Patient codes expire after five minutes and do not reveal your Pi wallet address.</li><li>Each provider request names its purpose, record categories, and whether amendments are requested.</li><li>You can approve, reject, or revoke provider access from Access approvals.</li></ul></Card></div>
    <div className="space-y-5"><Card title="Link sign-in methods"><p className="mb-3 text-xs leading-5 text-slate-500">Linking Pi and email lets you sign in either way to the same LockA account.</p>{profile?.email ? <div className="text-sm text-slate-300">Email confirmed: {profile.email}</div> : <div className="space-y-3"><Field label="Email address" type="email" value={linkEmail} onChange={(e) => setLinkEmail(e.target.value)} placeholder="you@example.com"/>{linkSent && <Field label="6-digit email code" inputMode="numeric" value={linkCode} onChange={(e) => setLinkCode(e.target.value)} placeholder="000000"/>}<button onClick={() => run(async () => { if (!linkSent) { await api(token, '/v1/auth/link/email/send-code', { method: 'POST', body: JSON.stringify({ email: linkEmail }) }); setLinkSent(true); setNotice('Email confirmation code sent.'); } else { await api(token, '/v1/auth/link/email/verify-code', { method: 'POST', body: JSON.stringify({ email: linkEmail, code: linkCode }) }); setNotice('Email linked to this account. You can now sign in with either method.'); setLinkSent(false); setLinkEmail(''); setLinkCode(''); } })} className="btn-secondary rounded-lg px-3 py-2 text-xs">{linkSent ? 'Confirm email link' : 'Link email by code'}</button></div>}{!profile?.piUid && <button onClick={() => run(async () => { if (!window.Pi) throw new Error('Open LockA in Pi Browser to link Pi sign-in.'); const pi = await window.Pi.authenticate(['username'], () => {}); await api(token, '/v1/auth/link/pi', { method: 'POST', body: JSON.stringify({ accessToken: pi.accessToken }) }); setNotice('Pi account linked. You can now sign in with Pi or email.'); })} className="btn-secondary mt-3 rounded-lg px-3 py-2 text-xs">Link Pi account</button>}</Card><Card title="Notifications" action={<span className="badge badge-cyan text-xs">{notifications.filter((n) => !n.readAt).length} new</span>}>{notifications.length ? <div className="space-y-3">{notifications.map((n) => <button key={n.id} onClick={() => { if (!n.readAt) api(token, `/v1/notifications/${n.id}/read`, { method: 'POST' }).then(() => setNotifications((old) => old.map((item) => item.id === n.id ? { ...item, readAt: new Date().toISOString() } : item))).catch(() => {}); }} className="block w-full rounded-xl bg-slate-950/50 p-3 text-left"><div className="font-medium text-white">{n.title}</div><p className="mt-1 text-sm text-slate-400">{n.body}</p><div className="mt-2 text-[10px] text-slate-600">{new Date(n.createdAt).toLocaleString()}{!n.readAt && <span className="ml-2 text-cyan-400">· new</span>}</div></button>)}</div> : <p className="text-sm text-slate-500">Notifications about provider approvals and record access will appear here.</p>}</Card></div>
  </div>;
}

function Provider({ profile, token, run, setNotice }) {
  const [form, setForm] = useState({ fullName: profile?.fullName || '', institution: '', profession: '', licenseNumber: '', country: '' });
  const [application, setApplication] = useState(null);
  const update = (key) => (event) => setForm((old) => ({ ...old, [key]: event.target.value }));
  useEffect(() => { api(token, '/v1/providers/me').then((r) => { setApplication(r.application); if (r.application) setForm((old) => ({ ...old, ...r.application })); }).catch(() => {}); }, [token]);
  return <Card title="Healthcare provider application"><p className="mb-4 text-sm text-slate-400">Use your professional details and institution. A LockA administrator reviews each application.</p>{application && <div className="mb-4 rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-sm text-slate-300">Application status: <strong className="capitalize">{application.status}</strong>{application.reviewNote && <p className="mt-1 text-slate-400">{application.reviewNote}</p>}</div>}<form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); run(async () => { await api(token, '/v1/providers/applications', { method: 'POST', body: JSON.stringify(form) }); setApplication({ ...form, status: 'pending' }); setNotice('Your provider application was submitted for LockA admin review.'); }); }}><Field label="Full name" value={form.fullName} onChange={update('fullName')} required/><Field label="Institution" value={form.institution} onChange={update('institution')} placeholder="Hospital, clinic, pharmacy…" required/><Field label="Profession" value={form.profession} onChange={update('profession')} placeholder="Physician, pharmacist…" required/><Field label="Professional license number" value={form.licenseNumber} onChange={update('licenseNumber')} placeholder="Optional"/><Field label="Country" value={form.country} onChange={update('country')} placeholder="Country of practice"/><div className="flex items-end"><button disabled={application?.status === 'approved'} className="btn-primary rounded-lg px-4 py-2.5">{application ? 'Update application' : 'Submit application'}</button></div></form></Card>;
}

function Scanner({ onToken }) {
  const videoRef = useRef(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stream;
    let active = true;
    let timer;
    async function scan() {
      try {
        if (!('BarcodeDetector' in window)) { setError('QR scanning is unavailable in this browser. Paste the patient code instead.'); return; }
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!active) { stream.getTracks().forEach((track) => track.stop()); return; }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const tick = async () => {
          if (!active) return;
          try {
            const codes = await detector.detect(videoRef.current);
            if (codes[0]?.rawValue) { onToken(codes[0].rawValue.replace(/^locka:discover:/, '')); return; }
          } catch (_) { /* Continue scanning until a code is found. */ }
          timer = window.setTimeout(tick, 300);
        };
        tick();
      } catch (_) { setError('Camera permission was not granted. Paste the patient code instead.'); }
    }
    scan();
    return () => { active = false; window.clearTimeout(timer); stream?.getTracks().forEach((track) => track.stop()); };
  }, [onToken]);
  return <div className="space-y-2"><video ref={videoRef} className="max-h-64 w-full rounded-xl bg-black" playsInline muted/><p className="text-xs text-slate-500">Point the camera at the patient’s temporary LockA QR code.</p>{error && <p className="text-xs text-amber-300">{error}</p>}</div>;
}

function Access({ token, profile, run, setNotice }) {
  const [requests, setRequests] = useState([]);
  const [discoveryToken, setDiscoveryToken] = useState('');
  const [purpose, setPurpose] = useState('');
  const [selected, setSelected] = useState([categories[0]]);
  const [canWrite, setCanWrite] = useState(false);
  const [scan, setScan] = useState(false);
  const refresh = useCallback(async () => { const r = await api(token, '/v1/access-requests'); setRequests(r.requests); }, [token]);
  useEffect(() => { refresh().catch(() => {}); }, [refresh]);
  const isPatient = profile?.providerStatus !== 'approved';
  async function sendRequest() {
    const clean = discoveryToken.replace(/^locka:discover:/, '').trim();
    await api(token, '/v1/access-requests', { method: 'POST', body: JSON.stringify({ discoveryToken: clean, purpose, categories: selected, canWrite }) });
    setDiscoveryToken(''); setPurpose(''); setNotice('Access request sent. The patient must approve before any record is available.'); await refresh();
  }
  async function decide(id, decision) {
    await api(token, `/v1/access-requests/${id}`, { method: 'PATCH', body: JSON.stringify({ decision }) });
    setNotice(`Access ${decision}.`); await refresh();
  }
  return <div className="grid gap-5 lg:grid-cols-2">
    <Card title="Access requests"><p className="mb-4 text-sm text-slate-400">Review provider identity, purpose, categories, and amendment permissions before deciding.</p>{requests.length ? <div className="space-y-3">{requests.map((r) => { const mine = r.patientAccountId === profile?.id; return <article key={r.id} className="rounded-xl border border-slate-800 bg-slate-950/50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm text-white">{mine ? (r.providerName || 'Healthcare provider') : 'Your request to a patient'}{r.institution ? ` · ${r.institution}` : ''}</strong><span className="rounded-full bg-slate-800 px-2 py-1 text-xs capitalize text-slate-300">{r.status}</span></div><p className="mt-2 text-sm text-slate-400">{r.purpose}</p><p className="mt-1 text-xs text-slate-500">Categories: {r.categories.join(', ') || 'none'} · {r.canWrite ? 'read and amend' : 'read only'}</p><p className="mt-1 text-xs text-slate-600">Expires {new Date(r.expiresAt).toLocaleDateString()}</p>{mine && (r.status === 'pending' || r.status === 'approved') && <div className="mt-3 flex gap-2">{r.status === 'pending' && <><button onClick={() => run(() => decide(r.id, 'approved'))} className="btn-primary rounded-lg px-3 py-1.5 text-xs">Approve</button><button onClick={() => run(() => decide(r.id, 'rejected'))} className="btn-secondary rounded-lg px-3 py-1.5 text-xs">Reject</button></>}{r.status === 'approved' && <button onClick={() => run(() => decide(r.id, 'revoked'))} className="btn-secondary rounded-lg px-3 py-1.5 text-xs">Revoke access</button>}</div>}</article>; })}</div> : <p className="text-sm text-slate-500">No access requests yet.</p>}</Card>
    <Card title="Request patient access"><p className="mb-4 text-sm text-slate-400">A provider must be approved by LockA before requesting record access. Patients approve each request in their app.</p>{isPatient ? <p className="rounded-lg border border-amber-900 bg-amber-950/30 p-3 text-sm text-amber-200">Provider access tools unlock after your provider profile is approved.</p> : <div className="space-y-4"><label className="block text-sm text-slate-300">Patient’s temporary sharing code<input value={discoveryToken} onChange={(e) => setDiscoveryToken(e.target.value)} placeholder="Paste or scan patient code" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 font-mono text-xs text-white"/></label><div className="flex gap-2"><button onClick={() => setScan(!scan)} className="btn-secondary rounded-lg px-3 py-2 text-xs">{scan ? 'Close scanner' : 'Scan patient QR'}</button></div>{scan && <Scanner onToken={(value) => { setDiscoveryToken(value); setScan(false); }}/>}<label className="block text-sm text-slate-300">Purpose<textarea value={purpose} onChange={(e) => setPurpose(e.target.value)} rows={3} maxLength={500} placeholder="Explain the care purpose for this request" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-sm text-white"/></label><fieldset><legend className="mb-2 text-sm text-slate-300">Requested categories</legend><div className="grid grid-cols-2 gap-2">{categories.map((c) => <label key={c} className="flex gap-2 text-xs text-slate-400"><input type="checkbox" checked={selected.includes(c)} onChange={(e) => setSelected((old) => e.target.checked ? [...old, c] : old.filter((x) => x !== c))}/>{c}</label>)}</div></fieldset><label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)}/>Request permission to amend these records</label><button disabled={!discoveryToken || purpose.trim().length < 5} onClick={() => run(sendRequest)} className="btn-primary rounded-lg px-4 py-2.5">Send request</button></div>}</Card>
  </div>;
}

function Records({ token, profile, run, setNotice }) {
  const [records, setRecords] = useState([]);
  const [approvedPatients, setApprovedPatients] = useState([]);
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [mode, setMode] = useState('file');
  const [file, setFile] = useState(null);
  const [tags, setTags] = useState('');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState({ patientAccountId: '', category: categories[0], title: '', content: '', amendmentReason: '', testName: '', result: '', observedAt: '', notes: '' });
  const provider = profile?.providerStatus === 'approved';
  const filteredRecords = records.filter((record) => `${record.title} ${record.category} ${record.filename || ''} ${(record.tags || []).join(' ')} ${record.result || ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const refresh = useCallback(async () => { const r = await api(token, '/v1/records'); setRecords(r.records); }, [token]);

  useEffect(() => {
    refresh().catch(() => {});
    if (provider) {
      api(token, '/v1/access-requests').then((result) => setApprovedPatients(result.requests.filter((r) => r.providerAccountId === profile.id && r.status === 'approved' && new Date(r.expiresAt) > new Date()))).catch(() => {});
    }
  }, [refresh, token, provider, profile?.id]);

  async function submitRecord() {
    if (mode === 'file') {
      if (!file) throw new Error('select_a_report_file');
      const formData = new FormData();
      if (form.patientAccountId) formData.append('patientAccountId', form.patientAccountId);
      formData.append('category', form.category);
      formData.append('title', form.title);
      formData.append('tags', JSON.stringify(tags.split(',').map((tag) => tag.trim()).filter(Boolean)));
      formData.append('file', file, file.name);
      for (const key of ['testName', 'result', 'observedAt', 'notes']) if (form[key]) formData.append(key, form[key]);
      const endpoint = selectedRecord ? `/v1/records/${selectedRecord.id}/files` : '/v1/records/files';
      await api(token, endpoint, { method: 'POST', body: formData });
      setNotice(selectedRecord ? 'Report amendment uploaded as a new encrypted version.' : 'Report uploaded and encrypted. The patient has been notified.');
    } else {
      const payload = { ...form, contentType: 'text/plain' };
      if (!payload.patientAccountId) delete payload.patientAccountId;
      const endpoint = selectedRecord ? `/v1/records/${selectedRecord.id}/amendments` : '/v1/records';
      await api(token, endpoint, { method: 'POST', body: JSON.stringify(payload) });
      setNotice(selectedRecord ? 'New encrypted record version added to the amendment history.' : 'Encrypted medical record added.');
    }
    setSelectedRecord(null);
    setFile(null);
    setTags('');
    setForm((current) => ({ ...current, title: '', content: '', testName: '', result: '', observedAt: '', notes: '', amendmentReason: '' }));
    await refresh();
  }

  async function viewRecord(record) {
    if (record.contentType !== 'text/plain') {
      const response = await fetch(`${API}/v1/records/${record.id}/file`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error((await response.json()).error || 'download_failed');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = record.filename || 'medical-report'; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }
    const result = await api(token, `/v1/records/${record.id}/content`);
    window.alert(`${record.title} · version ${result.version}\n\n${result.content}`);
  }

  function selectForAmendment(record) {
    setSelectedRecord(record);
    setMode(record.contentType === 'text/plain' ? 'text' : 'file');
    setForm((current) => ({ ...current, patientAccountId: record.patientAccountId, category: record.category, title: record.title, content: '', amendmentReason: '' }));
    setFile(null); setTags((record.tags || []).join(', '));
  }

  return <div className="grid gap-5 lg:grid-cols-[.9fr_1.1fr]">
    <Card title={selectedRecord ? `Add version to ${selectedRecord.title}` : 'Add a medical record'}>
      <div className="mb-4 flex gap-2"><button onClick={() => setMode('file')} className={`rounded-lg px-3 py-2 text-xs ${mode === 'file' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400'}`}>Upload report</button><button onClick={() => setMode('text')} className={`rounded-lg px-3 py-2 text-xs ${mode === 'text' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400'}`}>Enter text</button></div>
      {selectedRecord && <button onClick={() => setSelectedRecord(null)} className="mb-3 text-xs text-cyan-300">Cancel amendment</button>}
      <div className="space-y-3">
        {provider && !selectedRecord && <label className="block text-sm text-slate-300">Patient (approved access only)<select value={form.patientAccountId} onChange={(e) => setForm({ ...form, patientAccountId: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-xs text-white"><option value="">Choose patient</option>{approvedPatients.map((request) => <option key={request.id} value={request.patientAccountId}>Patient · {request.patientAccountId}</option>)}</select></label>}
        <label className="block text-sm text-slate-300">Record type<select disabled={!!selectedRecord} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-white">{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
        <Field label="Report title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Malaria rapid test result"/>
        {mode === 'file' ? <>
          <label className="block text-sm text-slate-300">Report file<input type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] || null)} className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-blue-700 file:px-3 file:py-2 file:text-xs file:text-white"/><span className="mt-1 block text-xs text-slate-500">PDF, JPG, or PNG · up to 15 MB. LockA encrypts it before storage.</span></label>
          <Field label="Tags (comma separated)" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="laboratory, malaria, positive"/>
          <Field label="Test name" value={form.testName} onChange={(e) => setForm({ ...form, testName: e.target.value })} placeholder="Malaria rapid diagnostic test"/>
          <Field label="Result summary" value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })} placeholder="Positive"/>
          <Field label="Test date" type="date" value={form.observedAt} onChange={(e) => setForm({ ...form, observedAt: e.target.value })}/>
          <label className="block text-sm text-slate-300">Notes<textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-sm text-white" placeholder="Optional clinical context"/></label>
        </> : <><label className="block text-sm text-slate-300">Record content<textarea value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} rows={5} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-sm text-white" placeholder="Enter record details. Content is encrypted before storage."/></label>{selectedRecord && <Field label="Amendment reason" value={form.amendmentReason} onChange={(e) => setForm({ ...form, amendmentReason: e.target.value })} placeholder="Describe the correction or update"/>}</>}
        <button disabled={!form.title || (mode === 'file' && (!file || !tags.trim())) || (mode === 'text' && !form.content) || (provider && !selectedRecord && !form.patientAccountId)} onClick={() => run(submitRecord)} className="btn-primary rounded-lg px-4 py-2.5">{selectedRecord ? 'Save new version' : mode === 'file' ? 'Upload encrypted report' : 'Save encrypted record'}</button>
        <p className="text-xs leading-5 text-slate-600">Files are encrypted before storage. Tags and report details help patients find results; prior versions remain in the record history.</p>
      </div>
    </Card>
    <Card title="Your accessible records" action={<button onClick={() => run(refresh)} className="btn-secondary rounded-lg px-3 py-1.5 text-xs">Refresh</button>}>
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find by title or tag" aria-label="Search medical records" className="mb-3 w-full rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-sm text-white"/>
      {filteredRecords.length ? <div className="space-y-2">{filteredRecords.map((record) => <article key={record.id} className="rounded-xl border border-slate-800 bg-slate-950/50 p-4">
        <button onClick={() => run(() => viewRecord(record))} className="block w-full text-left"><div className="flex items-center justify-between gap-2"><strong className="text-sm text-white">{record.title}</strong><span className="text-xs text-cyan-300">v{record.version}</span></div><div className="mt-1 text-xs text-slate-500">{record.category} · {record.filename || 'Text record'} · {new Date(record.updatedAt).toLocaleDateString()}</div>{record.testName && <div className="mt-2 text-xs text-slate-400">Test: {record.testName}{record.observedAt ? ` · ${record.observedAt}` : ''}</div>}{record.result && <div className="mt-2 text-sm text-slate-300">Result: {record.result}</div>}{record.tags?.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{record.tags.map((tag) => <span key={tag} className="rounded-full bg-cyan-950/60 px-2 py-1 text-[10px] text-cyan-200">{tag}</span>)}</div>}</button>
        <button onClick={() => selectForAmendment(record)} className="mt-2 text-xs text-cyan-300">Add report version</button>
      </article>)}</div> : <p className="text-sm text-slate-500">No records are available.</p>}
    </Card>
  </div>;
}

function Admin({ token, run, setNotice }) {
  const [applications, setApplications] = useState([]);
  const [admins, setAdmins] = useState([]);
  const [initialAdmin, setInitialAdmin] = useState(false);
  const [piUid, setPiUid] = useState('');
  const refresh = useCallback(async () => { const [result, people, me] = await Promise.all([api(token, '/v1/admin/providers'), api(token, '/v1/admin/admins'), api(token, '/v1/auth/me')]); setApplications(result.applications); setAdmins(people.admins); setInitialAdmin(me.user.isInitialAdmin); }, [token]);
  useEffect(() => { refresh().catch(() => {}); }, [refresh]);
  async function decide(id, decision) {
    await api(token, `/v1/admin/providers/${id}`, { method: 'PATCH', body: JSON.stringify({ decision }) });
    setNotice(`Provider application ${decision}.`); await refresh();
  }
  async function invite() {
    await api(token, '/v1/admin/admins', { method: 'POST', body: JSON.stringify({ piUid }) });
    setPiUid(''); setNotice('Admin invitation created. The initial LockA admin must approve it.');
  }
  async function approveAdmin(id) { await api(token, `/v1/admin/admins/${id}/approve`, { method: 'POST' }); setNotice('Admin invitation approved.'); await refresh(); }
  return <div className="space-y-5"><div className="grid gap-5 lg:grid-cols-[1fr_.7fr]"><Card title="Provider applications"><div className="space-y-3">{applications.map((p) => <article key={p.id} className="rounded-xl bg-slate-950/50 p-4"><div className="flex justify-between gap-3"><strong className="text-white">{p.fullName}</strong><span className="text-xs capitalize text-cyan-200">{p.status}</span></div><p className="mt-1 text-sm text-slate-400">{p.profession} · {p.institution}</p><p className="mt-1 text-xs text-slate-500">Pi UID: {p.piUid || 'not linked'}{p.licenseNumber ? ` · License: ${p.licenseNumber}` : ''}</p>{p.status === 'pending' && <div className="mt-3 flex gap-2"><button onClick={() => run(() => decide(p.id, 'approved'))} className="btn-primary rounded-lg px-3 py-1.5 text-xs">Approve</button><button onClick={() => run(() => decide(p.id, 'rejected'))} className="btn-secondary rounded-lg px-3 py-1.5 text-xs">Reject</button></div>}</article>)}{!applications.length && <p className="text-sm text-slate-500">No applications are awaiting review.</p>}</div></Card><Card title="Invite another admin"><p className="mb-3 text-sm leading-5 text-slate-400">Enter the target user’s Pi UID. The initial LockA admin must approve before the account receives admin permissions.</p><Field label="Pi UID" value={piUid} onChange={(e) => setPiUid(e.target.value)} placeholder="Pi account UID"/><button disabled={!piUid.trim()} onClick={() => run(invite)} className="btn-primary mt-3 rounded-lg px-4 py-2.5">Create admin invitation</button></Card></div><Card title="Admin invitations"><div className="space-y-2">{admins.map((person) => <div key={person.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-950/50 p-3"><div><div className="font-mono text-xs text-slate-300">{person.piUid}</div><div className="mt-1 text-xs capitalize text-slate-500">{person.status}</div></div>{person.status === 'pending' && initialAdmin && <button onClick={() => run(() => approveAdmin(person.id))} className="btn-primary rounded-lg px-3 py-1.5 text-xs">Initial admin approve</button>}</div>)}{!admins.length && <p className="text-sm text-slate-500">No admin invitations yet.</p>}{!initialAdmin && <p className="text-xs text-slate-600">Only the initial LockA admin can approve invitations.</p>}</div></Card></div>;
}
