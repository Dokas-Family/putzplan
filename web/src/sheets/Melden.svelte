<script>
  // Mogeln melden (Felix, 11.12.2026): anonym, mit Beweisvideo und Begründung. Die Admins entscheiden.
  import Head from '../parts/Head.svelte';
  import Icon from '../parts/Icon.svelte';
  import * as L from '../../../shared/logic.js';
  import { S, G, post } from '../lib/store.svelte.js';
  import { toast, tryDo } from '../lib/ui.svelte.js';
  let { member = null, entry = null, close } = $props();
  // svelte-ignore state_referenced_locally
  let who = $state(member || entry?.member_id || null), eid = $state(entry?.id || null), text = $state(''), file = $state.raw(null), busy = $state(false), pct = $state(0);
  const leute = $derived(G.active.filter(m => m.id !== S.meId));
  const grenze = new Date(Date.now() - 3 * 864e5).toISOString();
  const eintraege = $derived(who ? S.entries.filter(e => e.member_id === who && e.status === 'done' && !L.ADMIN_KINDS.has(e.task_id) && (e.after_at || '') >= grenze).sort((a, b) => (b.after_at || '').localeCompare(a.after_at || '')).slice(0, 12) : []);
  const zeit = iso => new Date(iso).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const MAX = 120e6;

  function pick(ev) {
    const f = ev.currentTarget.files?.[0] || null;
    if (f && f.size > MAX) { toast('Das Video ist zu groß (höchstens 120 MB). Bitte kürzer aufnehmen.'); ev.currentTarget.value = ''; return; }
    file = f;
  }
  // Mit Fortschritt hochladen (XHR kann das, fetch nicht)
  const hoch = (id, f) => new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/meldungen/${id}/video`);
    x.setRequestHeader('Content-Type', f.type || 'video/mp4');
    x.setRequestHeader('X-Putzplan', '1');
    x.upload.onprogress = e => { if (e.lengthComputable) pct = Math.round((100 * e.loaded) / e.total); };
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} if (x.status < 300) ok(d); else no(new Error(d.error || 'Das Video ging nicht hoch')); };
    x.onerror = () => no(new Error('Keine Verbindung. Bitte nochmal versuchen.'));
    x.send(f);
  });
  async function senden() {
    if (!who) return toast('Wen willst du melden?');
    if (text.trim().length < 15) return toast('Schreib bitte genauer, was passiert ist');
    if (!file) return toast('Ohne Beweisvideo geht es nicht');
    busy = true; pct = 0;
    const ok = await tryDo(async () => {
      const r = await post('/meldungen', { member_id: who, entry_id: eid, text: text.trim() });
      await hoch(r.id, file);
    });
    busy = false;
    if (!ok) return;
    toast('Gemeldet. Die Admins entscheiden. Niemand erfährt, dass du es warst.', 5000);
    close(true);
  }
</script>

<Head title="Mogeln melden" {close} />
<p class="sub"><Icon name="eye-off" size={14} /> Anonym: Niemand in der Familie sieht, wer gemeldet hat. Falschmeldungen kosten aber Gold.</p>

<p class="f">Wer hat gemogelt?</p>
<div class="pick">{#each leute as m (m.id)}<button class:on={who === m.id} onclick={() => { who = m.id; eid = null; }}>{m.emoji} {m.name}</button>{/each}</div>

{#if who}
  <p class="f">Bei welcher Aufgabe? (optional)</p>
  {#if eintraege.length}
    <div class="pick col">
      {#each eintraege as e (e.id)}<button class:on={eid === e.id} onclick={() => (eid = eid === e.id ? null : e.id)}>{e.title} <small>· {zeit(e.after_at)}</small></button>{/each}
    </div>
  {:else}<p class="hint">In den letzten 3 Tagen hat die Person nichts abgehakt.</p>{/if}
{/if}

<p class="f">Was ist passiert?</p>
<textarea class="inp" rows="4" bind:value={text} maxlength="1000" placeholder="z. B. Trockner nur zugemacht, die Wäsche war noch in der Waschmaschine. Danach Foto gemacht."></textarea>

<p class="f">Beweisvideo (Pflicht)</p>
<label class="btn sec wide filebtn">
  <Icon name={file ? 'check' : 'video'} size={16} />{file ? `${file.name.slice(0, 28)} (${Math.round(file.size / 1e6)} MB)` : 'Video aufnehmen oder auswählen'}
  <input type="file" accept="video/*" onchange={pick} hidden />
</label>

<button class="btn bad wide" style="margin-top:14px" disabled={busy} onclick={senden}>
  <Icon name="shield-alert" size={16} />{busy ? (pct ? `Lädt hoch … ${pct} %` : 'Wird gesendet …') : 'Melden'}
</button>
