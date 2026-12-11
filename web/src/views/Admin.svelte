<script>
  // Verwaltung für Admins: Aufgaben, Familie, Regeln, Protokoll.
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import { S, G, mem, mName, post, put, api } from '../lib/store.svelte.js';
  import { open, toast, tryDo, voteMsg } from '../lib/ui.svelte.js';
  import { roomOf, allRooms } from '../lib/rooms.js';
  import TaskEdit from '../sheets/TaskEdit.svelte';
  import MemberEdit from '../sheets/MemberEdit.svelte';
  import Person from '../sheets/Person.svelte';
  import Invite from '../sheets/Invite.svelte';
  import IconPick from '../sheets/IconPick.svelte';

  let tab = $state('aufgaben'), search = $state(''), room = $state('alle');
  // Notizen (nur lesen): werden beim Öffnen des Reiters geladen
  let notizen = $state.raw([]), notizenDa = $state(false), notizFuer = $state('');
  $effect(() => { if (tab === 'notizen') api('GET', '/notizen').then(r => { notizen = r.notizen; notizenDa = true; }, e => toast(e.message)); });
  const tasks = $derived(S.tasks.filter(t => !t.proposed_by).sort((a, b) => a.room.localeCompare(b.room) || a.title.localeCompare(b.title)));
  const rooms = $derived([...new Set(tasks.map(t => t.room))]);
  const shown = $derived(tasks.filter(t => (room === 'alle' || t.room === room) && (only === 'alle' || (only === 'dienst' ? t.pflicht && !t.per_person : !t.pflicht && !t.per_person)) && t.title.toLowerCase().includes(search.trim().toLowerCase())));
  const meta = t => `${t.freq === 'tage' ? L.daysOf(t).map(i => L.DAYS_SHORT[i]).join(', ') : L.FREQ[t.freq]}${t.freq === 'weekly' ? ` (${L.DAYS_SHORT[t.day || 1]})` : t.freq === 'monthly' ? ` (ab ${t.day || 1}.)` : L.einmalAb(t) ? ` (${L.abText(t)})` : ''} · ${t.minutes} Min · ${L.ptsOf(t)} P${t.leicht ? ' · auch für Kinder' : ''}${t.per_person ? ' · jeder für sich' : ''}`;
  const kind = t => (t.per_person ? null : t.pflicht ? ['brand', 'Dienst'] : ['warn', 'Extra']);
  let only = $state('alle'); // alle | dienst | extra
  const toggle = t => tryDo(() => post(`/tasks/${t.id}/active`, { active: !t.active }));

  const load = v => (v === 0 ? 'nichts' : v < 0.5 ? 'ganz wenig' : v < 1 ? 'weniger' : v === 1 ? 'normal' : 'mehr');
  const info = m => `${m.role === 'kind' ? 'nur leichte Aufgaben · ' : ''}Mo–Fr ${load(+m.w_weekday)} · WE ${load(+m.w_weekend)}${m.waschtag ? ` · Waschtag ${L.DAYS_SHORT[m.waschtag]}` : ''}`;
  const day = k => k.split('-').reverse().slice(0, 2).join('.') + '.';

  // Regeln: erst lokal ändern, dann speichern
  let rules = $state({ ziel_gross: 10, ziel_klein: 6, ...S.settings, dienst_regeln: JSON.parse(JSON.stringify(S.settings.dienst_regeln || {})) });
  // Dienstplan-Regeln je Person
  const rg = id => L.dienstRegel(rules, id);
  const setRg = (id, ch) => { rules.dienst_regeln = { ...rules.dienst_regeln, [id]: { ...rg(id), ...ch } }; };
  const toggleRoom = (id, room) => { const o = rg(id).ohne; setRg(id, { ohne: o.includes(room) ? o.filter(x => x !== room) : [...o, room] }); };
  const norm = o => JSON.stringify(Object.keys(o || {}).sort().map(id => { const r = L.dienstRegel({ dienst_regeln: o }, id); return [id, [...r.ohne].sort(), r.anzahl, r.mehr]; }).filter(([, o2, a, m]) => o2.length || a || m !== 1));
  const regelnDirty = $derived(norm(rules.dienst_regeln) !== norm(S.settings.dienst_regeln));
  const dirty = $derived(regelnDirty || ['tagesziel', 'ziel_gross', 'ziel_klein', 'min_minutes', 'review_first', 'koch_regel', 'erinnerung', 'dienste', 'extras_sperre', 'claude_aktiv', 'claude_prueft', 'video_pflicht'].some(k => rules[k] !== S.settings[k]));
  // Regeln gelten erst, wenn alle Admins zugestimmt haben: bis dahin wieder die geltenden zeigen
  async function saveRules() {
    let r;
    if (!(await tryDo(async () => { r = await put('/settings', rules); }))) return;
    toast(voteMsg(r, 'Regeln gespeichert'), r?.abstimmung ? 5000 : 2800);
    if (r?.abstimmung && !r.angenommen) rules = { ziel_gross: 10, ziel_klein: 6, ...S.settings, dienst_regeln: JSON.parse(JSON.stringify(S.settings.dienst_regeln || {})) };
  }
  let infos = $state(S.claudeInfos);
  async function saveInfos() {
    let r;
    if (await tryDo(async () => { r = await put('/claude-infos', { text: infos }); })) { if (r.freigabe && !r.angenommen) { infos = S.claudeInfos; return; } S.claudeInfos = r.claude_infos ?? infos; toast('Claude weiß jetzt Bescheid'); }
  }

  const stamp = iso => { const d = new Date(iso); return d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }) + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); };
  const undo = l => confirm('Diese Aktion zurücknehmen?') && tryDo(() => post(`/log/${l.id}/undo`));
</script>

{#snippet sw(on, onclick, label)}
  <button class="sw" class:on {onclick} role="switch" aria-checked={on} aria-label={label}><i></i></button>
{/snippet}

<div class="narrow">
  <div class="top">
    <h1 class="grow">Verwaltung</h1>
    <button class="btn sec sm" onclick={() => { S.tab = 'familie'; scrollTo(0, 0); }}><Icon name="arrow-left" size={16} />Familie</button>
  </div>
  <div class="seg">
    {#each [['aufgaben', 'Aufgaben'], ['familie', 'Familie'], ['regeln', 'Regeln'], ['protokoll', 'Protokoll'], ['notizen', 'Notizen']] as [k, l] (k)}<button class:on={tab === k} onclick={() => (tab = k)}>{l}</button>{/each}
  </div>

  {#if tab === 'aufgaben'}
    <div class="row" style="margin-bottom:10px">
      <input class="inp" bind:value={search} placeholder="Aufgabe suchen" />
      <button class="btn sm" onclick={() => open(TaskEdit)}><Icon name="plus" size={16} />Neu</button>
    </div>
    <div class="seg">
      {#each [['alle', 'Alle'], ['dienst', 'Dienste'], ['extra', 'Extras']] as [k, l] (k)}<button class:on={only === k} onclick={() => (only = k)}>{l} <small style="display:inline">{k === 'alle' ? tasks.length : tasks.filter(t => !t.per_person && (k === 'dienst') === !!t.pflicht).length}</small></button>{/each}
    </div>
    {#if only !== 'alle'}<p class="hint" style="margin:-4px 2px 10px">{only === 'dienst' ? 'Dienste verteilt der Dienstplan jeden Morgen reihum.' : 'Extras sind freiwillig und bringen Punkte obendrauf.'} Umstellen über den Stift bei der Aufgabe.</p>{/if}
    <div class="filter">
      <button class:on={room === 'alle'} onclick={() => (room = 'alle')}>Alle <em>{tasks.length}</em></button>
      {#each rooms as r (r)}<button class:on={room === r} onclick={() => (room = r)}><Icon name={roomOf(r, S.settings).icon} size={16} />{r}</button>{/each}
    </div>
    <section class="card list">
      {#each shown as t (t.id)}
        {@const r = roomOf(t.room, S.settings)}
        <div class="row" style={t.active ? '' : 'opacity:.55'}>
          <span class="tile" style="--c:{r.color}"><Icon name={r.icon} /></span>
          <div class="grow"><b>{t.title}</b>{#if kind(t)}{@const k = kind(t)} <span class="chip c-{k[0]}">{k[1]}</span>{/if}<small>{meta(t)}</small></div>
          <button class="icb" onclick={() => open(TaskEdit, { task: t })} aria-label="Bearbeiten"><Icon name="pencil" size={16} /></button>
          {@render sw(t.active, () => toggle(t), 'Aufgabe aktiv')}
        </div>
      {:else}
        <p class="empty">Nichts gefunden.</p>
      {/each}
    </section>
  {:else if tab === 'familie'}
    <section class="card list">
      {#each S.members as m (m.id)}
        <button class="row" style={m.active ? '' : 'opacity:.55'} onclick={() => open(m.active ? Person : MemberEdit, m.active ? { id: m.id } : { member: m })}>
          <span class="ava">{m.emoji}</span>
          <span class="grow">
            <b>{m.name}</b> <span class="chip c-brand">{L.ROLES[m.role]}</span>
            {#if !m.active}<span class="chip">pausiert</span>{:else if m.away_from && m.away_to >= G.calc.today}<span class="chip c-info">abwesend {day(m.away_from)} bis {day(m.away_to)}</span>{/if}
            {#if m.pin_help}<span class="chip c-warn"><Icon name="key-round" size={14} />PIN vergessen</span>{/if}
            <small>{info(m)}{m.has_pin ? '' : ' · noch keine PIN'}</small>
          </span>
          <Icon name="chevron-right" />
        </button>
      {/each}
    </section>
    <div class="quick">
      <button class="btn" onclick={() => open(MemberEdit)}><Icon name="user-plus" size={16} />Person hinzufügen</button>
      <button class="btn sec" onclick={() => open(Invite)}><Icon name="qr-code" size={16} />Einladen</button>
    </div>
  {:else if tab === 'regeln'}
    <section class="card list">
      <div class="row"><span class="icb"><Icon name="calendar-check" /></span><span class="grow"><b>Dienstplan</b><small>Jeden Morgen werden die Dienste fair verteilt. Aus: Jeder sucht sich Aufgaben bis zum Tagesziel aus.</small></span>{@render sw(rules.dienste, () => (rules.dienste = !rules.dienste), 'Dienstplan')}</div>
      {#if rules.dienste}
        <div class="row"><span class="icb"><Icon name="lock" /></span><span class="grow"><b>Erst Dienste, dann Extras</b><small>Kleinkram gibt es erst, wenn die eigenen Dienste erledigt sind</small></span>{@render sw(rules.extras_sperre, () => (rules.extras_sperre = !rules.extras_sperre), 'Extras erst nach den Diensten')}</div>
        {#if S.settings.plan_start}<p class="hint" style="margin:0 0 6px">{S.settings.plan_start > G.calc.today ? 'Startet am' : 'Läuft seit dem'} {day(S.settings.plan_start)} Ob eine Aufgabe Dienst oder Extra ist, steht unter „Aufgaben“.</p>{/if}
      {:else}
        <div class="row"><span class="icb"><Icon name="target" /></span><span class="grow"><b>Tagesziel</b><small>Punkte für eine Person mit normalem Pensum</small></span><input class="inp num-in" type="number" min="1" max="50" bind:value={rules.tagesziel} /></div>
        <div class="row"><span class="icb"><Icon name="user" /></span><span class="grow"><b>Mindestens pro Tag: Erwachsene</b><small>Punkte, auch bei wenig Pensum</small></span><input class="inp num-in" type="number" min="0" max="50" bind:value={rules.ziel_gross} /></div>
        <div class="row"><span class="icb"><Icon name="baby" /></span><span class="grow"><b>Mindestens pro Tag: Kinder</b><small>Punkte, auch bei wenig Pensum</small></span><input class="inp num-in" type="number" min="0" max="50" bind:value={rules.ziel_klein} /></div>
        <p class="hint" style="margin:0 0 6px">Änderungen am Tagesziel gelten ab morgen. Vergangene Tage und Serien bleiben, wie sie waren.</p>
      {/if}
      <div class="row"><span class="icb"><Icon name="timer" /></span><span class="grow"><b>Mindestzeit zwischen den Fotos</b><small>in Minuten</small></span><input class="inp num-in" type="number" min="0" max="60" bind:value={rules.min_minutes} /></div>
      <div class="row"><span class="icb"><Icon name="image" /></span><span class="grow"><b>Fotos bleiben dauerhaft gespeichert</b><small>Ältere lassen sich unter „Fotos“ nachladen</small></span><Icon name="infinity" /></div>
      <div class="row"><span class="icb"><Icon name="database-backup" /></span><span class="grow"><b>Letzte Sicherung</b><small>{S.backup ? stamp(S.backup) + ' · läuft jede Nacht' : 'noch keine gelaufen'}</small></span>{#if G.backupLate}<span class="chip c-bad">überfällig</span>{:else if S.backup}<span class="chip c-ok"><Icon name="check" size={14} />in Ordnung</span>{/if}</div>
      <div class="row"><span class="icb"><Icon name="eye" /></span><span class="grow"><b>Punkte zählen erst nach dem Prüfen</b><small>Aus: Punkte gibt es sofort, Ablehnen nimmt sie wieder weg</small></span>{@render sw(rules.review_first, () => (rules.review_first = !rules.review_first), 'Punkte erst nach dem Prüfen')}</div>
      <div class="row"><span class="icb"><Icon name="cooking-pot" /></span><span class="grow"><b>Wer kocht, räumt auf</b><small>Knopf unter „Extra“</small></span>{@render sw(rules.koch_regel, () => (rules.koch_regel = !rules.koch_regel), 'Koch-Regel')}</div>
      <div class="row"><span class="icb"><Icon name="sparkles" /></span><span class="grow"><b>Claude kommentiert neue Fotos</b><small>{S.claude ? 'Kurz nach jedem Abhaken, mit Benachrichtigung an die Person' : 'Auf dem Server ist noch kein Claude-Schlüssel eingetragen'}</small></span>{@render sw(rules.claude_aktiv, () => (rules.claude_aktiv = !rules.claude_aktiv), 'Claude kommentiert')}</div>
      {#if rules.claude_aktiv}<div class="row"><span class="icb"><Icon name="badge-check" /></span><span class="grow"><b>Claude darf abhaken</b><small>Was eindeutig passt, gilt als geprüft. Zurückgeben oder ablehnen bleibt bei euch.</small></span>{@render sw(rules.claude_prueft, () => (rules.claude_prueft = !rules.claude_prueft), 'Claude darf abhaken')}</div>{/if}
      <div class="row"><span class="icb"><Icon name="video" /></span><span class="grow"><b>Nachher als Video (10 bis 30 Sekunden)</b><small>Gegen Fake-Fotos: Wer abhakt, filmt das Ergebnis. Ohne Video zählt es nur halb.</small></span>{@render sw(rules.video_pflicht, () => (rules.video_pflicht = !rules.video_pflicht), 'Video-Pflicht')}</div>
      <div class="row"><span class="icb"><Icon name="bell" /></span><span class="grow"><b>Erinnerung um 17 Uhr</b><small>{rules.dienste ? 'wenn noch Dienste offen sind' : 'wenn noch Punkte zum Tagesziel fehlen'}</small></span>{@render sw(rules.erinnerung, () => (rules.erinnerung = !rules.erinnerung), 'Erinnerung')}</div>
    </section>
    {#if rules.dienste}
      <div class="sec-h"><h2><Icon name="calendar-check" size={16} />Extras je Person</h2></div>
      <section class="card list">
        {#each S.members.filter(m => m.active && !m.system) as m (m.id)}
          {@const r = rg(m.id)}
          <div style="padding:10px 0;border-bottom:1px solid var(--line)">
            <div class="row" style="padding:0 0 6px"><b>{m.emoji} {m.name}</b></div>
            <div class="pick"><small class="hint" style="align-self:center">Ohne:</small>{#each [...new Set(S.tasks.filter(t => t.active && t.per_person && t.room !== 'Eigenes Zimmer').map(t => t.room))] as room (room)}<button class:on={r.ohne.includes(room)} onclick={() => toggleRoom(m.id, room)}><Icon name={roomOf(room, S.settings).icon} size={14} /> {room}</button>{/each}</div>
          </div>
        {/each}
        <p class="hint" style="margin:8px 0 0">Blendet Extras „für jeden“ bei der Person aus. Dienste werden gut gemischt per Zufall verteilt, ohne Sonderregeln (Familienregel seit 11.12.2026). Böden bekommen nur die Kleinen. Ist jemand krank, fallen seine Dienste aus, nur Küche, Bad, Wohn- und Esszimmer und Katzen gehen an andere.</p>
      </section>
    {/if}
    <button class="btn wide" disabled={!dirty} onclick={saveRules}>Regeln speichern</button>
    <div class="sec-h"><h2><Icon name="sparkles" size={16} />Was Claude über euch wissen soll</h2></div>
    <section class="card">
      <p class="sub" style="margin-bottom:8px">Arbeitszeiten, Schule, wer gerade viel um die Ohren hat, wer geschont werden soll. Claude nutzt das für passende Kommentare. Sehen können das nur Admins.</p>
      <textarea class="inp" rows="6" maxlength="3000" bind:value={infos} placeholder="z. B. Mama arbeitet 12 Stunden am Tag, bitte schonen. Die Kleinen haben bis 13 Uhr Schule."></textarea>
      <button class="btn sec wide" style="margin-top:8px" disabled={infos === S.claudeInfos} onclick={saveInfos}>Speichern</button>
    </section>
    <div class="sec-h"><h2>Bereiche</h2><span class="cnt">Icon antippen zum Ändern</span></div>
    <section class="card">
      <div class="pick">
        {#each allRooms(S.tasks, S.settings) as name (name)}<button onclick={() => open(IconPick, { room: name })}><Icon name={roomOf(name, S.settings).icon} size={16} /> {name}</button>{/each}
      </div>
    </section>
  {:else if tab === 'notizen'}
    <p class="sub" style="margin-bottom:10px">Was Claude in den Chats aufgefallen ist, mit Zeit, Risiko und Anlass. Nur lesen: Notizen lassen sich nie löschen oder ändern.</p>
    <div class="pick" style="margin-bottom:10px">
      <button class:on={notizFuer === ''} onclick={() => (notizFuer = '')}>Alle</button>
      {#each S.members as m (m.id)}<button class:on={notizFuer === m.id} onclick={() => (notizFuer = m.id)}>{m.emoji} {m.name}</button>{/each}
    </div>
    <section class="card list">
      {#each notizen.filter(n => !notizFuer || n.member_id === notizFuer) as n (n.id)}
        <div class="row" style="align-items:flex-start">
          <span class="ava sm">{mem(n.member_id)?.emoji || '🙂'}</span>
          <div class="grow">
            <b>{mName(n.member_id)}</b> <span class="chip {n.risiko === 'hoch' ? 'c-bad' : n.risiko === 'mittel' ? 'c-warn' : ''}">Risiko {n.risiko}</span>
            <div>{n.text}</div>
            {#if n.anlass}<small>Anlass {n.anlass}</small>{/if}
          </div>
        </div>
      {:else}
        <p class="empty">{notizenDa ? 'Keine Notizen.' : 'Lädt …'}</p>
      {/each}
    </section>
  {:else}
    <p class="sub" style="margin-bottom:10px">Was Admins geändert haben, mit Zeit und Person. Vieles lässt sich hier zurücknehmen.</p>
    <section class="card list">
      {#each S.log as l (l.id)}
        <div class="row" style={l.undone ? 'opacity:.55' : ''}>
          <span class="ava sm">{mem(l.member_id)?.emoji || '🙂'}</span>
          <div class="grow"><b>{mName(l.member_id)}</b> {l.text}<small>{stamp(l.at)}{l.undone ? ' · zurückgenommen' : ''}</small></div>
          {#if l.can_undo}<button class="btn sec sm" onclick={() => undo(l)}><Icon name="undo-2" size={16} />Zurück</button>{/if}
        </div>
      {:else}
        <p class="empty">Noch keine Einträge.</p>
      {/each}
    </section>
  {/if}
</div>

<style>
  .num-in { width: 84px; text-align: center; flex: none; }
</style>
