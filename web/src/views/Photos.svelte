<script>
  // Fotos (Felix, 11.12.2026: übersichtlicher): oben „Offen“ (läuft, noch nicht geprüft, nachbessern) als große Karten,
  // „Archiv“ (geprüft) als kurze Liste, die sich beim Antippen aufklappt. Dazu Tage zum Antippen und ein Kalender.
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import Pair from '../parts/Pair.svelte';
  import Reactions from '../parts/Reactions.svelte';
  import { S, G, mem, mName, loadOlder } from '../lib/store.svelte.js';
  import { open, tryDo, toast } from '../lib/ui.svelte.js';
  import Review from '../sheets/Review.svelte';
  import TeamEdit from '../sheets/TeamEdit.svelte';
  // Team bearbeiten: wer angefangen hat oder selbst dabei ist, bis 24 Stunden nach dem Abhaken; Admins immer
  const teamEditable = e => (e.helpers.length || e.pending?.length) && (G.admin || ((e.member_id === S.meId || e.helpers.includes(S.meId)) && (e.status === 'started' || S.now - new Date(e.after_at) < 24 * 3600e3)));

  let tab = $state('offen'), who = $state('alle'), day = $state(null), limit = $state(20), loading = $state(false), auf = $state(null);
  const when = e => e.after_at || e.before_at || e.created_at || '';
  const isOffen = e => e.status === 'started' || !e.review || e.review === 'nach';
  const base = $derived.by(() => {
    const seen = new Set();
    return [...S.entries, ...S.older]
      .filter(e => !seen.has(e.id) && seen.add(e.id) && (e.status === 'done' || e.status === 'started') && !L.ADMIN_KINDS.has(e.task_id) && (who === 'alle' || L.involved(e, who)))
      .sort((a, b) => when(b).localeCompare(when(a)));
  });
  const offen = $derived(base.filter(isOffen)), archiv = $derived(base.filter(e => !isOffen(e)));
  const list = $derived((tab === 'offen' ? offen : archiv).filter(e => !day || L.dKey(new Date(when(e))) === day));

  // Die letzten 6 Tage zum Antippen, mit Anzahl (passt ohne Scrollen in eine Zeile, Älteres über den Kalender)
  const today = $derived(G.calc.today), yesterday = $derived(L.dKey(L.noon(G.calc.d, 1)));
  const tage = $derived(Array.from({ length: 6 }, (_, i) => L.noon(G.calc.d, i)).map(d => ({ k: L.dKey(d), d, n: (tab === 'offen' ? offen : archiv).filter(e => L.dKey(new Date(when(e))) === L.dKey(d)).length })));
  const dayLabel = k => { if (k === today) return 'Heute'; if (k === yesterday) return 'Gestern'; const d = L.fromKey(k); return `${L.DAYS[L.isoDay(d)]}, ${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear() === G.calc.d.getFullYear() ? '' : d.getFullYear()}`; };
  /** Kalender: ein älterer Tag lädt so lange nach, bis er da ist. */
  async function pickDate(ev) {
    const k = ev.currentTarget.value;
    if (!k) return;
    day = k; limit = 20;
    loading = true;
    for (let i = 0; i < 12 && S.olderMore && !base.some(e => L.dKey(new Date(when(e))) <= k); i++) if (!(await tryDo(loadOlder))) break;
    loading = false;
    if (!base.some(e => L.dKey(new Date(when(e))) === k)) toast('An dem Tag gibt es keine Fotos');
  }
  async function older() { loading = true; if (await tryDo(loadOlder)) limit += 30; loading = false; }
  const groups = $derived.by(() => {
    const out = [];
    for (const e of list.slice(0, limit)) { const k = L.dKey(new Date(when(e))); if (out.at(-1)?.k !== k) out.push({ k, items: [] }); out.at(-1).items.push(e); }
    return out;
  });
  const time = iso => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const dur = e => Math.max(1, Math.round((new Date(e.after_at) - new Date(e.before_at)) / 60000));
  const STATE = { nach: ['warn', 'rotate-ccw', 'Nachbessern'], ok: ['ok', 'check', 'Geprüft'] };
  const thumb = e => (e.after_photo || e.before_photo ? `/photos/${e.after_photo || e.before_photo}.t.jpg` : null);
  const likes = e => S.reactions.filter(r => r.entry_id === e.id).length;
</script>

<div class="top">
  <h1 class="grow">Fotos</h1>
  {#if G.admin && G.queue.length}<button class="btn sm" onclick={() => open(Review)}><Icon name="eye" size={16} />{G.queue.length} prüfen</button>{/if}
</div>

<div class="seg ftabs">
  <button class:on={tab === 'offen'} onclick={() => { tab = 'offen'; limit = 20; }}>Offen <em>{offen.length}</em></button>
  <button class:on={tab === 'archiv'} onclick={() => { tab = 'archiv'; limit = 20; }}><Icon name="archive" size={15} />Archiv <em>{archiv.length}</em></button>
</div>

<div class="filter">
  <button class:on={who === 'alle'} onclick={() => { who = 'alle'; limit = 20; }}><Icon name="users" size={16} />Alle</button>
  {#each G.active as m (m.id)}<button class:on={who === m.id} onclick={() => { who = m.id; limit = 20; }}>{m.emoji} {m.name}</button>{/each}
</div>

<div class="days">
  <button class="dd" class:on={!day} onclick={() => (day = null)}><small>Alle</small><b><Icon name="layers" size={16} /></b><i>{(tab === 'offen' ? offen : archiv).length}</i></button>
  {#each tage as t (t.k)}
    <button class="dd" class:on={day === t.k} class:leer={!t.n} onclick={() => { day = day === t.k ? null : t.k; limit = 20; }}>
      <small>{t.k === today ? 'Heute' : L.DAYS_SHORT[L.isoDay(t.d)]}</small><b>{t.d.getDate()}</b><i>{t.n || '–'}</i>
    </button>
  {/each}
  <label class="dd cal" class:on={day && !tage.some(t => t.k === day)} title="Älteren Tag wählen"><small>Tag</small><b><Icon name="calendar-days" size={16} /></b><i>wählen</i><input type="date" max={today} onchange={pickDate} /></label>
</div>
{#if day && !tage.some(t => t.k === day)}<p class="hint">{dayLabel(day)} · <button class="link" onclick={() => (day = null)}>alle Tage zeigen</button></p>{/if}

{#if tab === 'offen'}
  <div class="feed">
    {#each groups as g (g.k)}
      <div class="sec-h wide"><h2>{dayLabel(g.k)}</h2><span class="cnt">{g.items.length}</span></div>
      {#each g.items as e (e.id)}
        {@const st = e.status === 'started' ? ['brand', 'timer', 'Läuft'] : STATE[e.review] || ['brand', 'eye', 'Neu']}
        <article class="card" data-anchor={e.id}>
          <div class="row">
            <span class="ava sm">{mem(e.member_id)?.emoji || '🙂'}</span>
            <div class="grow">
              <b>{e.title}</b>
              <small>{mName(e.member_id)}{e.helpers.length ? ' mit ' + e.helpers.map(mName).join(', ') : ''} · {#if e.status === 'done'}{time(e.after_at)} · {dur(e)} Min{:else}seit {time(e.before_at)}{/if}</small>
            </div>
            <span class="chip c-{st[0]}"><Icon name={st[1]} size={14} />{st[2]}</span>
            {#if teamEditable(e)}<button class="icb" onclick={() => open(TeamEdit, { id: e.id })} aria-label="Team bearbeiten"><Icon name="users" size={16} />{#if e.pending?.length}<i class="nb">{e.pending.length}</i>{/if}</button>{/if}
          </div>
          <Pair entry={e} likeable={e.status === 'done'} />
          {#if e.status === 'done'}<Reactions entry={e} />{/if}
          {#if G.admin && e.status === 'done'}
            <div class="row" style="margin-top:10px;gap:8px">
              <button class="btn sm grow" onclick={() => open(Review, { only: e.id })}><Icon name="eye" size={16} />{e.review ? 'Urteil ändern' : 'Prüfen'}</button>
            </div>
          {/if}
        </article>
      {/each}
    {:else}
      <p class="empty wide">{day ? 'An dem Tag ist nichts offen.' : 'Alles geprüft. Ältere Fotos liegen im Archiv.'}</p>
    {/each}
  </div>
{:else}
  {#each groups as g (g.k)}
    <div class="sec-h"><h2>{dayLabel(g.k)}</h2><span class="cnt">{g.items.length}</span></div>
    <section class="card list alist">
      {#each g.items as e (e.id)}
        <button class="row" onclick={() => (auf = auf === e.id ? null : e.id)} data-anchor={e.id}>
          {#if thumb(e)}<img class="th" src={thumb(e)} alt="" loading="lazy" />{:else}<span class="th"></span>{/if}
          <span class="grow"><b>{e.title}</b><small>{mem(e.member_id)?.emoji} {mName(e.member_id)}{e.helpers.length ? ' +' + e.helpers.length : ''} · {time(e.after_at)}{likes(e) ? ` · ${likes(e)} ❤` : ''}</small></span>
          <Icon name={auf === e.id ? 'chevron-up' : 'chevron-down'} size={16} />
        </button>
        {#if auf === e.id}
          <div class="aopen">
            <Pair entry={e} likeable />
            <Reactions entry={e} />
            {#if G.admin}<button class="btn sec sm wide" style="margin-top:8px" onclick={() => open(Review, { only: e.id })}><Icon name="pencil" size={16} />Urteil ändern oder ablehnen</button>{/if}
          </div>
        {/if}
      {/each}
    </section>
  {:else}
    <p class="empty">{day ? 'An dem Tag ist nichts im Archiv.' : 'Noch nichts geprüft.'}</p>
  {/each}
{/if}

{#if list.length > limit}
  <button class="btn sec wide" onclick={() => (limit += 20)}>Mehr anzeigen ({list.length - limit})</button>
{:else if S.olderMore && !day}
  <button class="btn sec wide" disabled={loading} onclick={older}><Icon name="history" size={16} />{loading ? 'Lädt …' : 'Ältere Fotos laden'}</button>
{/if}
