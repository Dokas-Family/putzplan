<script>
  // Liegt über der App, bis man es bestätigt hat (Felix, 11.12.2026): Durchsagen, eigene Strafe, Meldungen für die Admins.
  import Icon from '../parts/Icon.svelte';
  import { S, post, mem, mName } from '../lib/store.svelte.js';
  import { toast, tryDo } from '../lib/ui.svelte.js';
  let { h, rest = 0 } = $props();
  const x = $derived(h.x);
  const when = iso => new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const bisText = k => (k ? new Date(k + 'T12:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' }) : '');
  const entry = $derived(x.entry_id ? S.entries.find(e => e.id === x.entry_id) || S.older.find(e => e.id === x.entry_id) : null);
  let busy = $state(false), gold = $state('mittel'), strafe = $state(''), bis = $state(''), falsch = $state(false), grund = $state(''), nein = $state(false);
  const GOLD = [['keine', 'Kein Gold'], ['wenig', 'Wenig'], ['mittel', 'Mittel'], ['hart', 'Hart']];
  const IDEEN = ['Handy weg', 'Kein Fernsehen', 'Schönschrift: 1 Seite', 'Extra-Dienst Küche', 'Kein Taschengeld'];

  function apply(r) { if (r?.meldungen) S.meldungen = r.meldungen; if (r?.durchsagen) S.durchsagen = r.durchsagen; }
  async function call(path, body, msg) {
    if (busy) return;
    busy = true;
    let r;
    const ok = await tryDo(async () => { r = await post(path, body); });
    busy = false;
    if (ok) { apply(r); if (msg) toast(msg); }
  }
  const gelesen = () => call(`/durchsagen/${x.id}/gelesen`, {});
  const gesehen = () => call(`/meldungen/${x.id}/gesehen`, {});
  function bestaetigen() {
    if (gold === 'keine' && !strafe.trim()) return toast('Gold-Strafe oder eine andere Strafe auswählen');
    call(`/meldungen/${x.id}/decide`, { urteil: 'bestaetigt', gold, strafe: strafe.trim(), bis }, `${mName(x.member_id)} ist bestraft`);
  }
  const abweisen = () => call(`/meldungen/${x.id}/decide`, { urteil: 'abgewiesen', falsch, grund: grund.trim() }, falsch ? 'Abgewiesen, Falschmeldung bestraft' : 'Abgewiesen');
</script>

<div class="pflicht hw">
  {#if h.k === 'durchsage'}
    <div class="row" style="padding:0 0 6px">
      <span class="tile c-warn"><Icon name="megaphone" /></span>
      <div class="grow"><small class="late">Durchsage{rest > 1 ? ` · noch ${rest - 1} weitere` : ''}</small><h2 style="margin:2px 0">von {mName(x.from_id)}</h2><small>{when(x.at)}</small></div>
    </div>
    <p class="hw-text">{x.text}</p>
    <button class="btn ok wide" disabled={busy} onclick={gelesen}><Icon name="check" size={16} />Gelesen</button>

  {:else if h.k === 'strafe'}
    <div class="row" style="padding:0 0 6px">
      <span class="tile c-bad"><Icon name="shield-alert" /></span>
      <div class="grow"><small class="late">Beim Mogeln erwischt</small><h2 style="margin:2px 0">Das wurde gemeldet und von einem Admin bestätigt</h2><small>{when(x.decided_at)}</small></div>
    </div>
    <p class="hw-text">{x.text}</p>
    {#if entry}<p class="hint">Aufgabe: „{entry.title}“. Sie zählt nicht und ist wieder offen.</p>{/if}
    <div class="vi" style="background:color-mix(in srgb,var(--bad) 12%,var(--card))">
      <b>Deine Strafe</b>
      <ul>
        {#if x.gold}<li>Kostet Gold ({x.gold >= 25 ? 'hart' : x.gold >= 12 ? 'mittel' : 'wenig'})</li>{/if}
        {#if x.strafe}<li>{x.strafe}{x.strafe_bis ? `, bis ${bisText(x.strafe_bis)}` : ''}</li>{/if}
      </ul>
    </div>
    <p class="hint">Ehrlich sein lohnt sich: Wer mogelt, verliert mehr, als er spart.</p>
    <button class="btn wide" disabled={busy} onclick={gesehen}><Icon name="check" size={16} />Verstanden</button>

  {:else if h.k === 'meldung'}
    <div class="row" style="padding:0 0 6px">
      <span class="ava sm">{mem(x.member_id)?.emoji || '🙂'}</span>
      <div class="grow"><small class="late">Mogeln gemeldet (anonym){rest > 1 ? ` · noch ${rest - 1} weitere` : ''}</small><h2 style="margin:2px 0">{mName(x.member_id)} soll gemogelt haben</h2><small>{when(x.at)}{entry ? ` · „${entry.title}“` : ''}</small></div>
    </div>
    <p class="hw-text">{x.text}</p>
    {#if x.video}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="hw-video" src={`/photos/${x.video}`} controls playsinline preload="metadata"></video>
    {:else}<p class="hint">Das Video wird noch verarbeitet.</p>{/if}
    {#if entry?.after_photo}<p class="hint">Der Eintrag dazu: abgehakt {when(entry.after_at)}.</p>{/if}
    {#if !nein}
      <p class="f">Gold-Strafe</p>
      <div class="pick">{#each GOLD as [k, l] (k)}<button class:on={gold === k} onclick={() => (gold = k)}>{l}</button>{/each}</div>
      <p class="f">Weitere Strafe (optional)</p>
      <input class="inp" bind:value={strafe} maxlength="300" placeholder="z. B. Handy weg bis Sonntag" />
      <div class="pick" style="margin-top:6px">{#each IDEEN as t (t)}<button onclick={() => (strafe = strafe ? `${strafe}, ${t}` : t)}>+ {t}</button>{/each}</div>
      {#if strafe.trim()}<p class="f">Bis wann?</p><input class="inp" type="date" bind:value={bis} />{/if}
      <div class="row" style="gap:8px;margin-top:12px">
        <button class="btn sec grow" disabled={busy} onclick={() => (nein = true)}>Abweisen …</button>
        <button class="btn bad grow" disabled={busy} onclick={bestaetigen}><Icon name="gavel" size={16} />Bestrafen</button>
      </div>
      <p class="hint">{entry ? 'Die Aufgabe wird dabei abgelehnt und ist wieder offen. ' : ''}Es kommt eine Notiz ans Profil. Wer gemeldet hat, bleibt geheim.</p>
    {:else}
      <p class="f">Warum abweisen? (optional)</p>
      <input class="inp" bind:value={grund} maxlength="200" placeholder="z. B. Im Video sieht man nichts" />
      <label class="row" style="gap:8px;margin-top:8px"><input type="checkbox" bind:checked={falsch} /><span>Falschmeldung: wer gemeldet hat, verliert Gold (bleibt trotzdem anonym)</span></label>
      <div class="row" style="gap:8px;margin-top:12px">
        <button class="btn sec grow" disabled={busy} onclick={() => (nein = false)}>Zurück</button>
        <button class="btn grow" disabled={busy} onclick={abweisen}>Abweisen</button>
      </div>
    {/if}
    <p class="hint">Die App geht erst weiter, wenn entschieden ist.</p>

  {:else if h.k === 'ok'}
    <div class="row" style="padding:0 0 6px">
      <span class="tile c-{x.status === 'bestaetigt' ? 'bad' : 'info'}"><Icon name="shield-alert" /></span>
      <div class="grow"><small class="late">Meldung entschieden</small><h2 style="margin:2px 0">{mName(x.decided_by)} hat die Meldung gegen {mName(x.member_id)} {x.status === 'bestaetigt' ? 'bestätigt' : 'abgewiesen'}</h2><small>{when(x.decided_at)}</small></div>
    </div>
    <p class="hw-text">{x.text}</p>
    {#if x.video}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="hw-video" src={`/photos/${x.video}`} controls playsinline preload="metadata"></video>
    {/if}
    {#if x.status === 'bestaetigt'}
      <div class="vi"><b>Strafe</b><ul>{#if x.gold}<li>Gold ({x.gold >= 25 ? 'hart' : x.gold >= 12 ? 'mittel' : 'wenig'})</li>{/if}{#if x.strafe}<li>{x.strafe}{x.strafe_bis ? `, bis ${bisText(x.strafe_bis)}` : ''}</li>{/if}</ul></div>
    {:else}
      <p class="hint">{x.falsch ? 'Als Falschmeldung bestraft.' : 'Nicht bestätigt.'}{x.strafe ? ` Grund: ${x.strafe}` : ''}</p>
    {/if}
    <button class="btn ok wide" disabled={busy} onclick={gesehen}><Icon name="check" size={16} />OK</button>
  {/if}
</div>
