<script>
  // Foto-Aufgabe, letzter Schritt: Claude hat Vorher und Nachher angesehen und schlägt Titel, Raum und Punkte vor.
  // Admins dürfen alles ändern (dann gilt es als geprüft), bei allen anderen bleibt der Vorschlag und die Admins prüfen.
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import Pair from '../parts/Pair.svelte';
  import { S, G, post, api, apply } from '../lib/store.svelte.js';
  import { toast, rain, tryDo } from '../lib/ui.svelte.js';
  import { allRooms, roomOf } from '../lib/rooms.js';
  import { DEFAULT_RAIN } from '../../../shared/logic.js';
  let { id, close } = $props();
  const e = $derived(S.entries.find(x => x.id === id));
  const v = $derived(e?.ai?.vorschlag);
  const ok = $derived(!!(v?.erkannt && v?.titel));
  const rooms = $derived(allRooms(S.tasks, S.settings));
  let title = $state(''), points = $state(2), room = $state('Extra'), filled = false, busy = $state(false), slow = $state(false);
  // Sobald der Vorschlag da ist, einmal in die Felder übernehmen
  $effect(() => { if (v && !filled) { filled = true; title = v.titel || ''; points = v.punkte || 2; room = v.raum || 'Extra'; } });
  const t = setTimeout(() => (slow = true), 45000);
  // Falls der Live-Kanal hängt: solange gewartet wird, alle 4 Sekunden selbst nachfragen
  const poll = setInterval(async () => {
    if (v || e?.status !== 'started') return;
    try { const r = await api('GET', `/foto/${id}`); if (r.entry) apply({ t: 'entries', row: r.entry }); } catch {}
  }, 4000);
  $effect(() => () => { clearTimeout(t); clearInterval(poll); });

  async function save() {
    if (busy) return;
    if ((G.admin || !ok) && !title.trim()) return toast('Was hast du gemacht?');
    busy = true;
    let res;
    const done = await tryDo(async () => { res = await post(`/foto/${id}/fertig`, { title, points, room }); });
    busy = false;
    if (!done) return;
    rain(G.me?.rain || DEFAULT_RAIN);
    toast(G.admin ? `Gespeichert: +${res.points} Punkte` : `+${res.points} Punkte. Die Admins schauen noch drüber.`, 3500);
    close(true);
  }
</script>

<Head title="Foto-Aufgabe" {close} />
{#if !e || e.status !== 'started'}
  <p class="sub">Diese Foto-Aufgabe ist schon gespeichert oder abgebrochen.</p>
  <button class="btn wide" onclick={() => close()}>Schließen</button>
{:else}
  <Pair entry={e} />
  {#if !v}
    <div class="strip c-info" style="margin-top:10px"><Icon name="loader-circle" size={16} /><span class="grow">{slow ? 'Claude braucht heute etwas länger. Du kannst das Fenster schließen und später unter „Meins“ auf „Weiter“ tippen.' : 'Claude schaut sich deine Fotos an …'}</span></div>
    {#if slow}<button class="btn wide sec" style="margin-top:8px" onclick={() => close('nochmal')}><Icon name="camera" size={16} />Neues Nachher-Foto</button>{/if}
  {:else}
    {#if ok}
      <div class="strip c-ok" style="margin-top:10px"><Icon name="wand-sparkles" size={16} /><span class="grow">Claude erkennt: <b>{v.titel}</b></span></div>
    {:else}
      <div class="strip c-warn" style="margin-top:10px"><Icon name="scan-search" size={16} /><span class="grow">{v.ohne ? 'Claude ist gerade nicht dabei.' : 'Claude erkennt auf den Fotos nichts Erledigtes.'} {v.kommentar || ''}</span></div>
    {/if}

    {#if G.admin || !ok}
      <label class="f" for="fv-title">Was hast du gemacht?</label>
      <input id="fv-title" class="inp" bind:value={title} maxlength="120" placeholder="z. B. Schuhregal im Flur aufgeräumt" />
    {/if}
    {#if G.admin}
      <p class="f">Raum</p>
      <div class="pick">{#each [...new Set([...rooms, 'Extra'])] as r (r)}<button class:on={room === r} onclick={() => (room = r)}><Icon name={roomOf(r, S.settings).icon} size={15} /> {r}</button>{/each}</div>
      <p class="f">Punkte</p>
      <div class="step">
        <button class="btn sec sm" onclick={() => (points = Math.max(1, points - 1))} aria-label="weniger">−</button>
        <b>+{points}</b>
        <button class="btn sec sm" onclick={() => (points = Math.min(30, points + 1))} aria-label="mehr">+</button>
      </div>
      {#if ok && v.grund}<p class="hint">Claude: {v.grund}</p>{/if}
    {:else if ok}
      <div class="fv-card">
        <span>Raum <b>{v.raum}</b></span>
        <span>Punkte <b>+{v.punkte}</b></span>
      </div>
      <p class="hint">Den Vorschlag schauen sich die Admins noch an. Passt etwas nicht, können sie es ändern.</p>
    {:else}
      <p class="hint">Dafür gibt es die üblichen +2 Extra-Punkte. Die Admins schauen noch drüber. Du kannst auch ein neues Nachher-Foto machen.</p>
    {/if}
    <button class="btn wide ok" style="margin-top:14px" disabled={busy} onclick={save}><Icon name="check" size={16} />Speichern</button>
    {#if !ok}<button class="btn wide sec" style="margin-top:8px" onclick={() => close('nochmal')}><Icon name="camera" size={16} />Neues Nachher-Foto</button>{/if}
  {/if}
{/if}

<style>
  .fv-card{display:flex;gap:10px;margin-top:12px}
  .fv-card span{flex:1;background:var(--soft);border-radius:12px;padding:10px 12px;font-size:13.5px;display:flex;flex-direction:column;gap:2px}
  .fv-card b{font-size:18px}
</style>
