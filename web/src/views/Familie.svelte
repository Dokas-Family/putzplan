<script>
  // Familie: wer heute was hat, die Woche als Rangliste mit Tagespunkten und (für Admins) was auf sie wartet.
  // Ersetzt die alte Übersicht und die Rangliste. Eine Person antippen: ihre Dienste, übernehmen, Admin-Aktionen.
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import Rings from '../parts/Rings.svelte';
  import { S, G, mName, post } from '../lib/store.svelte.js';
  import { open, toast, tryDo } from '../lib/ui.svelte.js';
  import { resetPin } from '../lib/act.js';
  import Review from '../sheets/Review.svelte';
  import Proposals from '../sheets/Proposals.svelte';
  import Late from '../sheets/Late.svelte';
  import Person from '../sheets/Person.svelte';
  import Action from '../sheets/Action.svelte';
  import Antraege from '../sheets/Antraege.svelte';
  import DutyPick from '../sheets/DutyPick.svelte';
  import Woche from '../sheets/Woche.svelte';
  import Melden from '../sheets/Melden.svelte';

  const c = $derived(G.calc), d = $derived(c.d), plan = $derived(c.plan);
  const dateLabel = $derived(d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }));
  const toAdmin = () => { S.tab = 'verwaltung'; scrollTo(0, 0); };

  // ---------- Wartet auf dich (Admins) ----------
  const yesterday = $derived(L.dKey(L.noon(d, 1)));
  const missed = $derived(S.entries.filter(e => e.status === 'missed' && L.dutyDay(e) === yesterday));
  const inbox = $derived(G.admin ? [
    G.backupLate && { icon: 'database-backup', c: 'bad', title: 'Sicherung überfällig', sub: `Zuletzt: ${new Date(S.backup).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}`, go: toAdmin },
    ...G.pinHelp.map(m => ({ icon: 'key-round', c: 'info', title: `PIN vergessen: ${m.name}`, sub: 'Antippen zum Zurücksetzen', go: () => resetPin(m) })),
    G.openAntraege.length && (() => {
      const v = G.openAntraege.filter(a => a.kind === 'abstimmung').length, w = G.openAntraege.filter(a => a.kind === 'meldung').length, n = G.openAntraege.length - v - w;
      return { icon: w ? 'shield-alert' : v ? 'vote' : 'send', c: w ? 'bad' : 'brand', title: v && !n && !w ? 'Abstimmung' : 'Anträge', sub: `${[v && `${v} ${v === 1 ? 'Abstimmung' : 'Abstimmungen'}`, n && `${n} ${n === 1 ? 'Antrag' : 'Anträge'}`, w && `${w} ${w === 1 ? 'Meldung' : 'Meldungen'}`].filter(Boolean).join(', ')} · ${[...new Set(G.openAntraege.map(a => mName(a.member_id)))].join(', ')}`, go: () => open(Antraege) };
    })(),
    // zwei Tage lang: eine Abstimmung, die am eigenen Nein gescheitert ist, lässt sich dort doch noch annehmen
    !G.openAntraege.length && S.antraege.some(a => a.kind === 'abstimmung' && a.status === 'abgelehnt' && a.stimmen?.[S.meId] === false && Date.now() - new Date(a.decided_at || a.created_at) < 48 * 3600e3) && { icon: 'rotate-ccw', c: 'info', title: 'Abstimmung abgelehnt', sub: 'Du warst dagegen. Antippen, falls du doch zustimmen möchtest', go: () => open(Antraege) },
    G.queue.length && { icon: 'eye', c: 'brand', title: 'Fotos prüfen', sub: `${G.queue.length} Vorher/Nachher-${G.queue.length === 1 ? 'Paar' : 'Paare'} noch nicht geprüft`, go: () => open(Review) },
    G.proposals.length && { icon: 'lightbulb', c: 'warn', title: 'Vorschläge', sub: `${G.proposals.length} neue Aufgaben-Ideen`, go: () => open(Proposals) },
    G.late.length && { icon: 'hourglass', c: 'warn', title: 'Liegengeblieben', sub: `${G.late.length} ${G.late.length === 1 ? 'Aufgabe wartet' : 'Aufgaben warten'} schon länger`, go: () => open(Late) },
    missed.length && { icon: 'calendar-x', c: 'bad', title: `Gestern ${missed.length} ${missed.length === 1 ? 'Dienst' : 'Dienste'} liegen geblieben`, sub: [...new Set(missed.map(e => mName(e.member_id)))].join(', '), go: () => open(Person, { id: missed[0].member_id }) },
  ].filter(Boolean) : []);

  // ---------- Heute ----------
  const running = $derived(S.entries.filter(e => e.status === 'started'));
  const early = $derived(plan && d.getHours() < 4); // vor 4 Uhr ist der Dienstplan für heute noch nicht verteilt
  const totalDuties = $derived(G.active.reduce((s, m) => s + c.per[m.id].duties.length, 0));
  const doneDuties = $derived(G.active.reduce((s, m) => s + c.per[m.id].dutiesDone, 0));
  function status(m) {
    const p = c.per[m.id];
    if (L.isAway(m, d)) return ['info', 'Abwesend'];
    if (p.krank) return ['info', 'Krank, gute Besserung'];
    if (p.frei) return ['info', 'Hat heute frei'];
    if (running.some(e => L.involved(e, m.id))) return ['brand', 'Putzt gerade'];
    if (plan) {
      if (!p.duties.length) return ['muted', early ? 'Dienste kommen um 4 Uhr' : 'Keine Dienste'];
      const left = p.duties.length - p.dutiesDone;
      return !left ? ['ok', 'Alles erledigt'] : p.dutiesDone ? ['warn', `Noch ${left} offen`] : ['bad', 'Noch nichts'];
    }
    if (!p.goal) return ['info', 'Hat heute frei'];
    return p.goalPts >= p.goal ? ['ok', 'Ring voll'] : p.goalPts ? ['warn', 'Fast geschafft'] : ['bad', 'Noch nichts'];
  }

  // ---------- Woche ----------

  // Standard: die letzten 7 Tage (Felix, 11.12.2026), umschaltbar auf heute und 30 Tage
  let seg = $state('woche');
  const qOf = p => (seg === 'monat' ? p.q30 : p.q7), gOf = p => (seg === 'monat' ? p.gold30 : p.gold7);
  // Reihenfolge: heute wer am wenigsten geschafft hat oben (Admins sehen sofort, wo es hängt), in der Woche nach Dienste-Quote und Gold
  const liste = $derived([...G.active].sort((a, b) => seg === 'heute' ? (c.per[a.id].ring ?? 2) - (c.per[b.id].ring ?? 2) || c.per[b.id].goldH - c.per[a.id].goldH : ((qOf(c.per[b.id])?.pct ?? -1) - (qOf(c.per[a.id])?.pct ?? -1)) || gOf(c.per[b.id]) - gOf(c.per[a.id])));
  const week = $derived(Array.from({ length: 7 }, (_, i) => L.noon(d, L.isoDay(d) - 1 - i)));
  // Tage, bevor es überhaupt Einträge gab, bleiben leer
  const since = $derived(S.entries.length ? L.dKey(new Date(S.entries.reduce((a, e) => (e.created_at < a ? e.created_at : a), S.entries[0].created_at))) : c.today);
  const royals = $derived(L.royals(c.st, d));

  // ---------- Admins: Dienstplan, schnelle Aktionen, Belohnungen ----------
  const openDuties = $derived(plan ? G.active.flatMap(m => c.per[m.id].duties.filter(e => e.status === 'todo')) : []);
  async function redo() {
    if (!confirm('Alle heute noch nicht angefangenen Dienste neu verteilen? Angefangenes und Erledigtes bleibt.')) return;
    let r;
    if (await tryDo(async () => { r = await post('/plan/redo'); })) toast(`${r.count} Dienste neu verteilt`);
  }
  const KIND = { bonus: ['ok', 'sparkles'], warn: ['bad', 'triangle-alert'], frei: ['info', 'tree-palm'] };
  const rewards = $derived(S.entries.filter(e => KIND[e.task_id] && e.status === 'done').sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 15));
  const dayOf = iso => new Date(iso).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
  const revoke = e => confirm('Zurücknehmen?') && tryDo(() => post(`/entries/${e.id}/revoke`));
  const QUICK = [['bonus', 'star', 'Belohnen', 'ok'], ['warn', 'triangle-alert', 'Abmahnen', 'bad'], ['frei', 'tree-palm', 'Frei', 'info'], ['assign', 'clipboard-list', 'Zuweisen', 'brand'], ['durchsage', 'megaphone', 'Durchsage', 'warn']];
</script>

<div class="narrow">
  <div class="top">
    <div class="grow"><h1>Familie</h1><p class="sub">{dateLabel}</p></div>
    <button class="icb lg" onclick={() => open(Melden)} aria-label="Mogeln melden" title="Mogeln melden (anonym)"><Icon name="shield-alert" /></button>
    {#if G.admin}<button class="icb lg" onclick={toAdmin} aria-label="Verwaltung"><Icon name="settings" /></button>{/if}
  </div>

  {#if inbox.length}
    <section class="card list inbox">
      {#each inbox as x (x.title)}
        <button class="row" onclick={x.go}><span class="tile c-{x.c}"><Icon name={x.icon} /></span><span class="grow"><b>{x.title}</b><small>{x.sub}</small></span><Icon name="chevron-right" size={18} /></button>
      {/each}
    </section>
  {/if}

  <div class="sec-h">
    <h2>{seg === 'heute' ? 'Heute' : seg === 'monat' ? 'Letzte 30 Tage' : 'Letzte 7 Tage'}</h2>
    <span class="cnt grow">{seg === 'heute' ? (plan && totalDuties ? `${doneDuties} von ${totalDuties} Diensten` : '') : ''}</span>
    <div class="seg mini grow-0">
      <button class:on={seg === 'heute'} onclick={() => (seg = 'heute')}>Heute</button>
      <button class:on={seg === 'woche'} onclick={() => (seg = 'woche')}>7 Tage</button>
      <button class:on={seg === 'monat'} onclick={() => (seg = 'monat')}>30 Tage</button>
    </div>
  </div>
  <section class="card list ppl">
    {#if royals.length}<p class="royal"><Icon name="crown" size={15} />{royals.map(r => `${L.royalTitle(r.m)} ${r.m.name}`).join(' & ')} {royals.length > 1 ? 'regieren' : 'regiert'} diese Woche</p>{/if}
    {#each liste as m (m.id)}
      {@const p = c.per[m.id]}
      {@const [col, text] = status(m)}
      <button class="row person" onclick={() => open(Person, { id: m.id })}>
        {#if seg === 'heute'}
          <Rings white={p.ring} gold={p.ring == null || p.ring >= 1 ? p.goldH : 0} size={46} label={m.emoji} emoji />
        {:else}
          <Rings white={qOf(p)?.pct == null ? null : qOf(p).pct / 100} gold={gOf(p)} size={46} label={m.emoji} emoji bad={!!S.sperren[m.id]} />
        {/if}
        <span class="grow">
          <b>{m.name}{#if royals.some(r => r.m.id === m.id)}{' '}<Icon name="crown" size={13} />{/if}{#if S.sperren[m.id]}{' '}<Icon name="lock" size={13} />{/if}{#if G.strafenAktiv.some(x => x.member_id === m.id)}{' '}<Icon name="shield-alert" size={13} />{/if}{#if G.admin && !S.push[m.id]}{' '}<span title="Keine Benachrichtigungen auf dem Handy"><Icon name="bell-off" size={13} /></span>{/if}</b>
          {#if seg === 'heute'}
            <small class="st c-{col}">{text}{p.goldH > 0 ? ` · Gold ${Math.round(100 * p.goldH)} %` : ''}</small>
          {:else}
            <small>{qOf(p)?.pct != null ? `Dienste ${qOf(p).pct} %` : 'kaum Dienste'}{gOf(p) > 0 ? ` · Gold ${Math.round(100 * gOf(p))} %` : ''}{qOf(p)?.verpasst ? ` · ${qOf(p).verpasst} verpasst` : ''}</small>
            {#if seg === 'woche'}<span class="wk">{#each week as x (x.getTime())}{@const s = L.dayState(c.st, c.ix, m, x, d, since)}<i class="d {s}" title={L.DAYS_SHORT[L.isoDay(x)]}></i>{/each}</span>{/if}
          {/if}
        </span>
        <Icon name="chevron-right" size={16} />
      </button>
    {/each}
    <div class="legend">
      <span><i class="lg-w"></i>Dienste</span><span><i class="lg-g"></i>Anteil an den Extras</span>{#if G.admin && G.active.some(m => !S.push[m.id])}<span><Icon name="bell-off" size={12} />ohne Benachrichtigung</span>{/if}
      {#if seg !== 'heute'}<button class="link" onclick={() => open(Woche)}>Im Detail</button>{/if}
    </div>
  </section>

  {#if G.admin}
    <div class="sec-h"><h2>Schnell</h2></div>
    <div class="quickrow">
      {#each QUICK as [k, icon, label, col] (k)}
        <button class="qa c-{col}" onclick={() => open(Action, { kind: k })}><span class="tile"><Icon name={icon} /></span>{label}</button>
      {/each}
    </div>

    {#if plan}
      <details class="card list">
        <summary><Icon name="calendar-check" />Dienstplan heute <span class="cnt grow">{openDuties.length} nicht angefangen</span><Icon name="chevron-down" size={16} /></summary>
        {#each openDuties as e (e.id)}
          <div class="row">
            <span class="ava sm">{G.active.find(m => m.id === e.member_id)?.emoji || '🙂'}</span>
            <div class="grow"><b>{e.title}</b><small>{mName(e.member_id)}</small></div>
            <button class="icb" onclick={() => open(DutyPick, { entry: e })} aria-label="Jemand anderem geben"><Icon name="shuffle" size={16} /></button>
          </div>
        {:else}
          <p class="sub">Alle Dienste von heute sind angefangen oder erledigt.</p>
        {/each}
        <button class="btn sec sm wide" style="margin-top:8px" onclick={redo}><Icon name="shuffle" size={16} />Neu verteilen</button>
        <p class="hint">Jeden Morgen um 4 Uhr wird verteilt. Wer frei hat, krank oder abwesend ist, gibt seine Dienste automatisch ab.</p>
      </details>
    {/if}
  {/if}

  {#if rewards.length}
    <details class="card list">
      <summary><Icon name="gift" />Gold, Strafen, freie Tage <span class="cnt grow">{rewards.length}</span><Icon name="chevron-down" size={16} /></summary>
      {#each rewards as e (e.id)}
        {@const sick = e.task_id === 'frei' && e.note === 'krank'}
        <div class="row">
          <span class="tile c-{KIND[e.task_id][0]}"><Icon name={sick ? 'thermometer' : KIND[e.task_id][1]} /></span>
          <div class="grow"><b>{mName(e.member_id)}: {e.title}</b><small>{e.task_id === 'frei' ? `${sick ? 'krank' : 'frei'} am ${dayOf(e.after_at)}` : `${dayOf(e.after_at)} · ${e.points > 0 ? 'Gold dazu' : 'kostet Gold'}`}</small></div>
          {#if G.admin}<button class="icb" onclick={() => revoke(e)} aria-label="Zurücknehmen"><Icon name="undo-2" size={16} /></button>{/if}
        </div>
      {/each}
    </details>
  {/if}
</div>
