import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { boot } from './lib/store.svelte.js';

mount(App, { target: document.getElementById('app') });

// iPhone: kein versehentliches Zoomen mit zwei Fingern. In der Großansicht von Fotos bleibt es erlaubt.
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, e => { if (!e.target.closest?.('.zoom')) e.preventDefault(); }, { passive: false });
// Fehler vom Handy an den Server melden, damit man sieht, was z. B. auf einem iPhone schiefgeht
const melde = (kind, msg) => { try { fetch('/api/handy-log', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Putzplan': '1' }, body: JSON.stringify({ kind, msg: String(msg).slice(0, 400), where: location.hash || location.pathname, ua: navigator.userAgent }) }).catch(() => {}); } catch {} };
addEventListener('error', e => melde('fehler', `${e.message} @${e.filename?.split('/').pop()}:${e.lineno}`));
addEventListener('unhandledrejection', e => melde('promise', e.reason?.stack || e.reason?.message || e.reason));
if (/iPhone|iPad/.test(navigator.userAgent) && localStorage.getItem('pp_ua') !== navigator.userAgent) { localStorage.setItem('pp_ua', navigator.userAgent); setTimeout(() => melde('start', matchMedia('(display-mode: standalone)').matches ? 'Home-Bildschirm' : 'Safari'), 3000); }
boot();
if ('serviceWorker' in navigator && !import.meta.env.DEV) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
