<script>
  // Heute: oben der eigene Stand, darunter nur, was zu tun ist. Erledigtes und Extras klappen sich ein.
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import Rings from '../parts/Rings.svelte';
  import { S, G, mem, mName, taskOf, krankWartet } from '../lib/store.svelte.js';
  import { start, finish, redo, cancel, join, dropEntry, redeem, decideHelper, fotoAufgabe, fotoWeiter, jokerSetzen } from '../lib/act.js';
  import { open, toast } from '../lib/ui.svelte.js';
  import { roomOf } from '../lib/rooms.js';
  import Extra from '../sheets/Extra.svelte';
  import Royal from '../sheets/Royal.svelte';
  import Help from '../sheets/Help.svelte';
  import Krank from '../sheets/Krank.svelte';
  import Woche from '../sheets/Woche.svelte';
  import Melden from '../sheets/Melden.svelte';

  let room = $state('alle');
  const c = $derived(G.calc), me = $derived(G.me), d = $derived(c.d), plan = $derived(c.plan);
  const my = $derived(c.per[me.id]);
  const mins = iso => Math.max(0, Math.floor((S.now - new Date(iso)) / 60000));
  const hhmm = iso => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const isFoto = e => e.task_id === 'adhoc' && String(e.note || '').startsWith('foto');
  const roomName = e => (e.task_id === 'adhoc' ? (String(e.note || '').startsWith('foto:') && e.note.slice(5)) || 'Extra' : taskOf(e.task_id)?.room || 'Extra');
  const locked = $derived(G.extrasLocked);
  const lockHint = () => toast(G.rot ? `Deine Woche ist rot. Extras gehen erst wieder ab ${L.QUOTE.frei} %.` : `Erst deine Dienste, dann Extras. Noch ${G.myOpen.length} offen.`);

  // Meins: nachbessern, läuft gerade, Dienste, Eigenes für mich
  const mine = $derived(S.entries.filter(e => L.involved(e, me.id)));
  const fix = $derived(mine.filter(e => e.status === 'done' && e.review === 'nach'));
  const running = $derived(mine.filter(e => e.status === 'started'));
  const todo = $derived(mine.filter(e => e.status === 'todo' && e.member_id === me.id));
  const duties = $derived(todo.filter(L.isDuty));
  const ownExtras = $derived(todo.filter(e => !L.isDuty(e)));
  const personal = $derived(L.personalTasksFor(c.st, me, d).filter(t => !L.entryFor(c.ix, t, d, me.id)));
  const openCount = $derived(fix.length + running.length + duties.length + personal.length + (plan ? 0 : ownExtras.length));
  const doneToday = $derived(mine.filter(e => e.status === 'done' && !L.ADMIN_KINDS.has(e.task_id) && L.dKey(new Date(e.after_at)) === c.today).sort((a, b) => b.after_at.localeCompare(a.after_at)));
  const extrasDone = $derived(doneToday.filter(e => !L.isDuty(e)).length);

  // Gemeinsame Aufgaben, die heute dran oder liegengeblieben sind und noch niemand hat
  const openTasks = $derived(G.shared.filter(t => !L.entryFor(c.ix, t, d, null))
    .sort((a, b) => (G.kid ? (b.leicht ? 1 : 0) - (a.leicht ? 1 : 0) : 0) || (L.overdueInPeriod(b, d) ? 1 : 0) - (L.overdueInPeriod(a, d) ? 1 : 0)));
  const freeDuties = $derived(plan ? openTasks.filter(t => t.pflicht) : []); // Dienste, die keiner bekommen hat: jeder darf
  const extras = $derived(plan ? openTasks.filter(t => !t.pflicht) : openTasks);
  const rooms = $derived([...new Set(extras.map(t => t.room))]);
  const inRoom = name => room === 'alle' || name === room;
  const others = $derived(S.entries.filter(e => e.status === 'started' && !L.involved(e, me.id) && e.task_id !== 'adhoc'));
  const early = $derived(S.tasks.filter(t => t.active && !t.per_person && (t.freq === 'weekly' || t.freq === 'monthly') && !L.dueOn(t, d) && !L.overdueInPeriod(t, d) && !L.entryFor(c.ix, t, d, null)));
  $effect(() => { if (room !== 'alle' && !rooms.includes(room)) room = 'alle'; });

  const royals = $derived(L.royals(c.st, d));
  const iAmRoyal = $derived(royals.some(r => r.m.id === me.id));
  const royalDay = $derived(iAmRoyal && L.royalDayTaken(c.st, me, d));
  const washToday = $derived(+me.waschtag === L.isoDay(d)), washTomorrow = $derived(+me.waschtag === L.isoDay(d) % 7 + 1);
  const beforePlan = $derived(plan && d.getHours() < 4 && !my.duties.length); // vor 4 Uhr ist noch nicht verteilt
  const greet = $derived(d.getHours() < 11 ? 'Guten Morgen' : d.getHours() < 18 ? 'Hi' : 'Guten Abend');
  const left = $derived(plan ? my.duties.length - my.dutiesDone : Math.max(0, my.goal - my.goalPts));
  // Goldring: erst, wenn der eigene Ring voll ist (oder es heute nichts zu tun gab)
  const goldOn = $derived(my.ring == null || my.ring >= 1 ? my.goldH : 0);
  const heroTitle = $derived(my.krank ? 'Gute Besserung' : my.frei ? 'Heute hast du frei' : beforePlan ? 'Gleich geht es los'
    : plan ? (!my.duties.length ? 'Heute keine Dienste' : left ? `Noch ${left} ${left === 1 ? 'Dienst' : 'Dienste'}` : 'Alles geschafft')
    : !my.goal ? 'Heute hast du frei' : left ? 'Fast geschafft' : 'Ring voll');
  const heroText = $derived(my.krank || my.frei ? (goldOn ? `Trotzdem ${Math.round(100 * goldOn)} % des Golds heute.` : 'Erhol dich gut.')
    : beforePlan ? 'Deine Dienste kommen um 4 Uhr.'
    : my.ring != null && my.ring < 1 ? 'Dann ist dein Ring voll. Danach holst du dir mit Extras Gold.'
    : goldOn >= 0.999 ? 'Goldring voll: Die Extras heute hast nur du gemacht.' : goldOn ? `Dein Goldring: ${Math.round(100 * goldOn)} % aller Extras heute.` : 'Mit Extras holst du dir den Goldring.');
  // Unterseiten statt langer Listen: Liegt noch, Extras, Heute erledigt
  let view = $state(null);
  const show = v => { view = v; scrollTo(0, 0); };
  const TITLE = { offen: 'Liegt noch', extras: 'Extras für Gold', erledigt: 'Heute erledigt' };
  const SUB = { offen: 'Hat keiner bekommen, jeder darf', extras: 'Wer mehr macht, bekommt mehr vom Goldring', erledigt: 'Deine Dienste und Extras von heute' };
  // Sonderaktion (Felix, 11.12.2026: Besuch von Sven): Countdown, wie viel vom Haus schon fertig ist
  const aktion = $derived.by(() => {
    const a = S.aktion;
    if (!a?.bis || c.today > a.bis || !a.tasks?.length) return null;
    const done = a.tasks.filter(id => S.entries.some(e => e.task_id === id && e.status === 'done')).length;
    return { n: a.tasks.length, done };
  });
</script>

{#snippet tile(name)}
  {@const r = roomOf(name, S.settings)}
  <span class="tile" style="--c:{r.color}"><Icon name={r.icon} /></span>
{/snippet}
{#snippet go(fn, label = 'Starten', icon = 'camera', kind = '')}
  <button class="go {kind}" onclick={fn} aria-label={label} title={label}><Icon name={icon} size={19} /></button>
{/snippet}
{#snippet gold(t)}
  {@const tk = t.task_id ? taskOf(t.task_id) : null}
  {@const g = t.task_id ? { points: L.isDuty(t) ? 0 : +t.points || (tk ? L.ptsOf(tk) : 0), bonus: tk?.bonus } : t}
  {@const n = L.goldStufe(g)}
  {#if n}<span class="gstk" title={`+${L.goldWert(g)} Gold`} aria-label={`${L.goldWert(g)} Gold`}>{#each Array(n) as _, i (i)}<Icon name="sparkle" size={12} />{/each}<em>+{L.goldWert(g)}</em></span>{/if}
{/snippet}
{#snippet extraGo(fn)}
  {#if locked}<button class="go sec" onclick={lockHint} aria-label="Gesperrt, erst deine Dienste"><Icon name="lock" size={17} /></button>{:else}{@render go(fn)}{/if}
{/snippet}

<div class="narrow">
{#if !view}
  <section class="hero">
    <Rings white={my.ring} gold={goldOn} size={92} bad={G.rot} label={my.krank ? '🤒' : my.frei ? '🌴' : null} sub={plan && my.duties.length ? `${my.dutiesDone} von ${my.duties.length}` : ''} />
    <div class="grow">
      <small class="hello">{greet}, {me.name} {me.emoji}</small>
      <h1>{heroTitle}</h1>
      <p>{heroText}</p>
      <div class="hstats">
        {#if my.streak}<span><Icon name="flame" size={14} />{my.streak} {my.streak === 1 ? 'Tag' : 'Tage'}</span>{/if}
        {#if my.joker}<span><Icon name="ticket" size={14} />{my.joker} Joker</span>{/if}
        {#if my.q7?.pct != null}<button class="link" onclick={() => open(Woche)}><i class="qdot c-{L.quoteFarbe(my.q7.pct)}"></i>Woche {my.q7.pct} %</button>{/if}
      </div>
    </div>
  </section>

  {#if !my.krank && krankWartet(me.id)}
    <button class="note c-warn" onclick={() => open(Krank)}><Icon name="clock" size={17} /><span class="grow">Krankmeldung abgeschickt, wird noch geprüft. Du bist noch nicht krankgeschrieben, bis dahin bleiben deine Dienste.</span><Icon name="chevron-right" size={16} /></button>
  {/if}
  {#if G.rot}
    <button class="note c-bad" onclick={() => open(Woche)}><Icon name="lock" size={17} /><span class="grow">Deine Woche ist rot ({S.sperren[me.id]?.pct ?? my.q7?.pct} %). Keine Extras, kein Joker, kein freier Tag, bis du wieder bei {L.QUOTE.frei} % bist.</span><Icon name="chevron-right" size={16} /></button>
  {/if}
  {#if !plan && my.bank > 0 && left > 0 && !my.frei}
    <button class="note c-brand" onclick={() => confirm('Vom Konto einlösen? Dann ist dein Ring heute voll.') && redeem()}><Icon name="piggy-bank" size={17} /><span class="grow">Vom Konto einlösen, Ring füllen</span><Icon name="chevron-right" size={16} /></button>
  {/if}
  {#if aktion}
    <div class="aktion">
      <div class="row" style="padding:0;gap:10px"><span class="tile c-gold"><Icon name="party-popper" /></span><span class="grow"><b>{S.aktion.titel}</b><small>{S.aktion.text}</small></span><span class="num">{aktion.done}/{aktion.n}</span></div>
      <div class="abar"><i style="width:{Math.round((100 * aktion.done) / Math.max(1, aktion.n))}%"></i></div>
    </div>
  {/if}
  {#each G.strafenAktiv.filter(x => x.member_id === S.meId) as x (x.id)}<div class="note c-bad"><Icon name="shield-alert" size={17} /><span class="grow">Strafe bis {new Date(x.strafe_bis + 'T12:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' })}: {x.strafe}</span></div>{/each}
  {#if washTomorrow && !washToday}<div class="note c-info"><Icon name="shirt" size={17} /><span>Morgen ist dein Waschtag</span></div>{/if}
  {#if royals.length}
    <div class="note c-warn">
      <Icon name="crown" size={17} />
      <span class="grow">{royals.map(r => `${L.royalTitle(r.m)} ${r.m.name}`).join(' & ')} {royals.length > 1 ? 'regieren' : 'regiert'} diese Woche{#if royalDay} · dein freier Tag: {L.DAYS[L.isoDay(new Date(royalDay.after_at))]}{/if}</span>
      {#if iAmRoyal && !royalDay}<button class="btn warn sm" onclick={() => open(Royal)}>Tag wählen</button>{/if}
    </div>
  {/if}

  {#if openCount}
    <div class="sec-h"><h2>{plan ? 'Deine Dienste' : 'Für dich'}</h2><span class="cnt">{plan ? `${my.dutiesDone} von ${my.duties.length}` : `${openCount} offen`}</span></div>
    <section class="card list tasks">
      {#each fix as e (e.id)}
        <div class="row" data-anchor={e.id}>
          <span class="tile c-warn"><Icon name="rotate-ccw" /></span>
          <div class="grow"><b>{e.title}</b><small><span class="late">Nur teilweise: kostet Gold, zählt halb, bis du nachbesserst</span>{e.review_note ? `: ${e.review_note}` : ''}</small></div>
          {@render go(() => redo(e), 'Neues Nachher-Foto', 'camera', 'warn')}
        </div>
      {/each}
      {#each running as e (e.id)}
        <div class="row" data-anchor={e.id}>
          {@render tile(roomName(e))}
          <div class="grow"><b>{e.title}</b><small class="on">{#if isFoto(e)}{e.ai?.vorschlag ? 'Claudes Vorschlag ist da' : e.ai?.wartet ? 'Claude schaut sich die Fotos an' : `läuft seit ${mins(e.before_at)} Min`}{:else}läuft seit {mins(e.before_at)} Min{e.helpers.length ? ` · mit ${[e.member_id, ...e.helpers].filter(x => x !== me.id).map(mName).join(', ')}` : ''}{/if}</small></div>
          {@render gold(e)}
          {#if e.member_id === me.id && isFoto(e)}
            <button class="icb" onclick={() => cancel(e)} aria-label="Abbrechen"><Icon name="x" size={16} /></button>
            <button class="btn ok sm" onclick={() => fotoWeiter(e)}><Icon name={e.after_photo ? 'wand-sparkles' : 'camera'} size={16} />Weiter</button>
          {:else if e.member_id === me.id}
            <button class="icb" onclick={() => cancel(e)} aria-label="Abbrechen"><Icon name="x" size={16} /></button>
            <button class="btn ok sm" onclick={() => finish(e)}><Icon name="camera" size={16} />Fertig</button>
          {:else}
            <span class="chip c-brand"><Icon name="handshake" size={14} />Du hilfst</span>
          {/if}
        </div>
        {#if e.member_id === me.id}
          {#each e.pending as h (h)}
            <div class="row ask">
              <span class="ava sm">{mem(h)?.emoji || '🙂'}</span>
              <div class="grow"><b>{mName(h)} möchte mithelfen</b></div>
              <button class="icb" onclick={() => decideHelper(e, h, false)} aria-label="Ablehnen"><Icon name="x" size={16} /></button>
              <button class="btn ok sm" onclick={() => decideHelper(e, h, true)}><Icon name="check" size={16} />Ja</button>
            </div>
          {/each}
        {/if}
      {/each}
      {#each duties as e (e.id)}
        <div class="row" data-anchor={e.id}>
          {@render tile(roomName(e))}
          <div class="grow"><b>{e.title}</b><small>{roomName(e)}{e.fuer ? ` · für ${mName(e.fuer)}` : e.created_by === 'plan' ? '' : e.note === 'koch' ? ' · wer kocht, räumt auf' : ` · von ${mName(e.created_by)}`}{#if L.dutyDay(e) < c.today}{' · '}<span class="late">seit {L.DAYS[L.isoDay(new Date(e.created_at))]}</span>{/if}</small></div>
          {@render gold(e)}
          {#if my.joker && e.status === 'todo' && !G.rot}<button class="icb" onclick={() => jokerSetzen(e, my.joker)} aria-label="Joker einsetzen" title="Joker einsetzen"><Icon name="ticket" size={16} /></button>{/if}
          {@render go(() => start({ entry: e }))}
        </div>
      {/each}
      {#each personal as t (t.id)}
        <div class="row" data-anchor={t.id}>
          {@render tile(t.room)}
          <div class="grow"><b>{t.title}</b><small>nur für dich{t.freq === 'monthly' ? ' · bis Monatsende' : t.freq === 'weekend' ? ' · dieses Wochenende' : ''}</small></div>
          {@render gold(t)}
          {@render go(() => start({ task: t }))}
        </div>
      {/each}
      {#if !plan}
        {#each ownExtras as e (e.id)}
          <div class="row" data-anchor={e.id}>
            <span class="tile c-brand"><Icon name="sparkles" /></span>
            <div class="grow"><b>{e.title}</b><small>selbst eingetragen</small></div>
            {@render gold(e)}
            <button class="icb" onclick={() => dropEntry(e)} aria-label="Von der Liste nehmen"><Icon name="x" size={16} /></button>
            {@render go(() => start({ entry: e }))}
          </div>
        {/each}
      {/if}
    </section>
  {/if}

  <div class="sec-h"><h2>Mehr</h2></div>
  <section class="card list menu">
    <button class="row" onclick={locked ? lockHint : fotoAufgabe}>
      <span class="tile c-brand"><Icon name={locked ? 'lock' : 'camera'} /></span>
      <span class="grow"><b>Foto-Aufgabe</b><small>{locked ? (G.rot ? 'Gesperrt, deine Woche ist rot' : 'Erst deine Dienste') : 'Vorher, nachher, Claude erkennt es'}</small></span>
      <Icon name="chevron-right" size={16} />
    </button>
    {#if freeDuties.length || others.length}
      <button class="row" onclick={() => show('offen')}>
        <span class="tile c-warn"><Icon name="circle-alert" /></span>
        <span class="grow"><b>{plan && freeDuties.length ? 'Liegt noch' : 'Gerade dran'}</b><small>{plan && freeDuties.length ? 'hat keiner, jeder darf' : 'andere putzen gerade, hilf mit'}</small></span>
        <span class="num">{freeDuties.length + others.length}</span><Icon name="chevron-right" size={16} />
      </button>
    {/if}
    <button class="row" onclick={() => show('extras')}>
      <span class="tile c-gold"><Icon name="sparkles" /></span>
      <span class="grow"><b>{plan ? 'Extras für Gold' : 'Offen für alle'}</b><small>{plan && locked ? 'erst deine Dienste' : 'was du zusätzlich machen kannst'}</small></span>
      <span class="num">{extras.length + (plan ? ownExtras.length : 0)}</span><Icon name="chevron-right" size={16} />
    </button>
    {#if doneToday.length}
      <button class="row" onclick={() => show('erledigt')}>
        <span class="tile c-ok"><Icon name="circle-check" /></span>
        <span class="grow"><b>Heute erledigt</b><small>{extrasDone ? `davon ${extrasDone} ${extrasDone === 1 ? 'Extra' : 'Extras'}` : 'deine Dienste und Extras'}</small></span>
        <span class="num">{doneToday.length}</span><Icon name="chevron-right" size={16} />
      </button>
    {/if}
  </section>

  <div class="foot-links">
    <button class="link" onclick={() => open(Help)}><Icon name="circle-help" size={15} />So funktioniert's</button>
    <button class="link" onclick={() => open(Krank)}><Icon name="thermometer" size={15} />{my.krank ? 'Krankmeldung' : krankWartet(me.id) ? 'Krankmeldung wird geprüft' : 'Krank melden'}</button>
  </div>
{:else}
  <div class="top">
    <button class="icb lg" onclick={() => show(null)} aria-label="Zurück"><Icon name="arrow-left" /></button>
    <div class="grow"><h1>{TITLE[view]}</h1><p class="sub">{SUB[view]}</p></div>
    {#if view === 'extras'}<button class="btn sec sm" onclick={() => open(Extra)}><Icon name="plus" size={16} />Eigene</button>{/if}
  </div>
  {#if view === 'offen'}
    <section class="card list tasks">
      {#each others as e (e.id)}
        <div class="row">
          <span class="ava sm">{mem(e.member_id)?.emoji || '🙂'}</span>
          <div class="grow"><b>{e.title}</b><small>{mName(e.member_id)}{e.helpers.length ? ' + ' + e.helpers.map(mName).join(', ') : ''} · seit {mins(e.before_at)} Min</small></div>
          {@render gold(e)}
          {#if e.pending.includes(me.id)}<span class="chip"><Icon name="hourglass" size={14} />Angefragt</span>
          {:else}<button class="btn sec sm" onclick={() => join(e)}><Icon name="handshake" size={16} />Helfen</button>{/if}
        </div>
      {/each}
      {#each freeDuties as t (t.id)}
        <div class="row">
          {@render tile(t.room)}
          <div class="grow"><b>{t.title}</b><small>{t.room} · ~{t.minutes} Min{#if L.overdueInPeriod(t, d)}{' · '}<span class="late">liegt {L.lateLabel(t)}</span>{/if}</small></div>
          {@render gold({ ...t, pflicht: 0 })}
          {@render go(() => start({ task: t }))}
        </div>
      {:else}
        <p class="empty">Nichts mehr offen.</p>
      {/each}
    </section>
  {:else if view === 'extras'}
    {#if plan && locked}<button class="note c-warn" onclick={lockHint}><Icon name="lock" size={17} /><span class="grow">{G.rot ? 'Deine Woche ist rot, Extras sind gesperrt.' : `Erst deine Dienste, dann Extras. Noch ${G.myOpen.length} offen.`}</span></button>{/if}
    {#if rooms.length > 1}
      <div class="filter">
        <button class:on={room === 'alle'} onclick={() => (room = 'alle')}>Alle</button>
        {#each rooms as r (r)}<button class:on={room === r} onclick={() => (room = r)}><Icon name={roomOf(r, S.settings).icon} size={15} />{r}</button>{/each}
      </div>
    {/if}
    <section class="card list tasks">
      {#if plan}
        {#each ownExtras as e (e.id)}
          <div class="row">
            <span class="tile c-brand"><Icon name="sparkles" /></span>
            <div class="grow"><b>{e.title}</b><small>selbst eingetragen</small></div>
            {@render gold(e)}
            <button class="icb" onclick={() => dropEntry(e)} aria-label="Von der Liste nehmen"><Icon name="x" size={16} /></button>
            {@render extraGo(() => start({ entry: e }))}
          </div>
        {/each}
      {/if}
      {#each extras.filter(t => inRoom(t.room)) as t (t.id)}
        <div class="row">
          {@render tile(t.room)}
          <div class="grow"><b>{t.title}</b><small>{t.room} · ~{t.minutes} Min{#if L.overdueInPeriod(t, d)}{' · '}<span class="late">liegt {L.lateLabel(t)}</span>{/if}{G.kid ? (t.leicht ? ' · leicht' : ' · mit Hilfe') : ''}</small></div>
          {@render gold(t)}
          {#if plan}{@render extraGo(() => start({ task: t }))}{:else}{@render go(() => start({ task: t }))}{/if}
        </div>
      {:else}
        {#if !ownExtras.length}<p class="empty">Alles erledigt. Die Bude glänzt! ✨</p>{/if}
      {/each}
    </section>
    {#if early.length}
      <div class="sec-h"><h2>Später dran</h2><span class="cnt">schon vorziehen?</span></div>
      <section class="card list tasks">
        {#each early as t (t.id)}
          <div class="row">
            {@render tile(t.room)}
            <div class="grow"><b>{t.title}</b><small>{t.freq === 'weekly' ? `eigentlich ${L.DAYS[t.day || 1]}` : `ab dem ${t.day || 1}.`}</small></div>
            {#if plan && !t.pflicht && locked}{@render extraGo(() => {})}{:else}{@render go(() => start({ task: t }), 'Jetzt machen', 'camera', 'sec')}{/if}
          </div>
        {/each}
      </section>
    {/if}
  {:else}
    <section class="card list">
      {#each doneToday as e (e.id)}
        <div class="row">
          <span class="tile c-ok"><Icon name="check" /></span>
          <div class="grow"><b>{e.title}</b><small>{hhmm(e.after_at)} Uhr{e.helpers.length ? ' · im Team' : ''}{plan ? (L.isDuty(e) ? ' · Dienst' : ' · Extra') : ''}</small></div>
          {#if plan && !L.isDuty(e)}<span class="gold-ic"><Icon name="sparkles" size={16} /></span>{/if}
        </div>
      {/each}
    </section>
  {/if}
{/if}
</div>
