<script>
  // Krank melden: für sich selbst, Admins auch für andere. Zählt wie frei, die Dienste gehen an die anderen.
  // Seit 15.12.2026 (Felix): nur mit Grund und nur eine Krankmeldung pro Tag. Solange die Admins noch nicht zugestimmt
  // haben, zeigt eine Uhr, dass sie abgeschickt ist und geprüft wird (noch nicht krankgeschrieben).
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import { S, G, mName, krankWartet } from '../lib/store.svelte.js';
  import { krank, gesund } from '../lib/act.js';
  let { member = null, close } = $props();
  const id = $derived(member || S.meId), self = $derived(id === S.meId);
  // schon krank gemeldet: ab welchem Tag bis wann
  const sick = $derived(S.entries.filter(e => e.task_id === 'frei' && e.note === 'krank' && e.status === 'done' && e.member_id === id && e.period >= G.calc.today).map(e => e.period).sort());
  const later = $derived(sick.filter(k => k > G.calc.today));
  // abgeschickt, aber noch nicht von allen Admins bestätigt
  const wartet = $derived(krankWartet(id));
  const admins = $derived(S.members.filter(m => m.role === 'admin' && m.active));
  // heute schon eine gestellt, die abgelehnt wurde: die nächste geht erst morgen
  const heuteNein = $derived(S.antraege.find(a => a.kind === 'abstimmung' && a.status === 'abgelehnt' && a.vorschlag?.art === 'krank' && a.member_id === id && L.dKey(new Date(a.created_at)) === G.calc.today));
  const day = k => L.fromKey(k).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' });
  const span = tage => (!tage?.length ? '' : tage.length === 1 ? day(tage[0]) : `${day(tage[0])} bis ${day(tage.at(-1))}`);
  const OPTS = [[1, 'Nur heute'], [2, 'Heute und morgen'], [3, '3 Tage']];
  let grund = $state(''), fehlt = $state(false), feld = $state();
  async function go(n) {
    if (grund.trim().length < 3) { fehlt = true; feld?.focus(); return; }
    const r = await krank(n, id, grund.trim());
    if (r?.angenommen) close(); // sonst bleibt das Fenster offen und zeigt die Uhr
  }
  async function well() { await gesund(id); close(); }
</script>

<Head title={self ? 'Krank melden' : `${mName(id)} krank melden`} {close} />
{#if sick.length}
  <div class="note c-info"><Icon name="thermometer" size={18} /><span>{self ? 'Du bist' : `${mName(id)} ist`} krank gemeldet bis {day(sick.at(-1))}.</span></div>
  {#if later.length}<button class="btn ok wide" style="margin-top:12px" onclick={well}><Icon name="heart" size={16} />Wieder gesund ab morgen</button>{/if}
  <p class="hint">Heute bleibt, wie es ist. {later.length ? '' : 'Für morgen ist nichts mehr eingetragen.'}</p>
{:else if wartet}
  <div class="kwartet">
    <span class="kuhr"><Icon name="clock" size={30} /></span>
    <b>Abgeschickt, wird noch geprüft</b>
    <p>{self ? 'Du bist' : `${mName(id)} ist`} noch nicht krankgeschrieben. Erst wenn alle Admins zugestimmt haben, gehen die Dienste an die anderen. Bis dahin bleiben sie.</p>
  </div>
  <p class="sub" style="margin-top:12px">{span(wartet.vorschlag?.tage)}{wartet.vorschlag?.grund ? ` · Grund: „${wartet.vorschlag.grund}“` : ''}</p>
  <div class="row" style="flex-wrap:wrap;gap:6px;margin-top:8px">
    {#each admins as m (m.id)}
      {@const v = wartet.stimmen?.[m.id]}
      <span class="chip {v === true ? 'c-ok' : ''}"><Icon name={v === true ? 'thumbs-up' : 'clock'} size={14} />{m.name}</span>
    {/each}
  </div>
  <p class="hint">Eine weitere Krankmeldung geht erst morgen.</p>
{:else if heuteNein}
  <div class="note c-bad"><Icon name="circle-x" size={18} /><span>Die Krankmeldung von heute wurde abgelehnt. Eine neue geht erst morgen.</span></div>
  <p class="hint">Pro Tag gibt es eine Krankmeldung. War die Ablehnung ein Versehen, kann der Admin, der dagegen war, unter Anträge doch noch zustimmen.</p>
{:else}
  <p class="sub">{self ? 'Gute Besserung! Wenn alle Admins zustimmen, gehen deine Dienste an die anderen und deine Serie bleibt stehen.' : `Wenn alle Admins zustimmen, gehen die Dienste von ${mName(id)} an die anderen und die Serie bleibt stehen.`}</p>
  <label class="kfrage" for="kgrund">{self ? 'Was hast du?' : `Was hat ${mName(id)}?`} <small>Pflicht</small></label>
  <input id="kgrund" class="inp" class:kleer={fehlt} bind:this={feld} bind:value={grund} maxlength="160" placeholder="z. B. Fieber, Magen-Darm, Migräne" autocomplete="off" oninput={() => (fehlt = false)} />
  {#if fehlt}<p class="hint kwarn">Bitte erst den Grund eintragen. Ohne Grund geht keine Krankmeldung raus.</p>{/if}
  <div class="opts">
    {#each OPTS as [n, label] (n)}
      <button class="opt" onclick={() => go(n)}><Icon name="thermometer" size={18} /><span class="grow">{label}</span><Icon name="chevron-right" size={16} /></button>
    {/each}
  </div>
  <p class="hint">Pro Tag geht eine Krankmeldung. Die Admins sehen den Grund.</p>
{/if}

<style>
  .kwartet { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 18px 16px; border-radius: 16px; background: color-mix(in srgb, var(--warn) 13%, var(--card)); color: var(--warn-t); }
  .kwartet b { font-size: 17px; }
  .kwartet p { margin: 0; font-size: 13.5px; color: var(--ink); }
  .kuhr { display: grid; place-items: center; width: 58px; height: 58px; border-radius: 50%; background: color-mix(in srgb, var(--warn) 22%, var(--card)); animation: kpuls 2.4s ease-in-out infinite; }
  @keyframes kpuls { 50% { box-shadow: 0 0 0 10px color-mix(in srgb, var(--warn) 0%, transparent); transform: scale(1.05); } 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--warn) 35%, transparent); } }
  .kfrage { display: block; font-weight: 700; margin: 14px 0 6px; }
  .kfrage small { display: inline; font-weight: 600; color: var(--bad-t); margin-left: 4px; }
  .kleer { border-color: var(--bad) !important; }
  .kwarn { color: var(--bad-t); margin-top: 6px; }
  @media (prefers-reduced-motion: reduce) { .kuhr { animation: none; } }
</style>
