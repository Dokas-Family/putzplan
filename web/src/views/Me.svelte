<script>
  import Icon from '../parts/Icon.svelte';
  import Rings from '../parts/Rings.svelte';
  import { S, G, switchPerson, leave, krankWartet } from '../lib/store.svelte.js';
  import { open, toast, tryDo } from '../lib/ui.svelte.js';
  import { enablePush, pushOn, isIOS, isStandalone } from '../lib/push.js';
  import { ROLES } from '../../../shared/logic.js';
  import Points from '../sheets/Points.svelte';
  import EmojiEdit from '../sheets/EmojiEdit.svelte';
  import TaskEdit from '../sheets/TaskEdit.svelte';
  import Invite from '../sheets/Invite.svelte';
  import Help from '../sheets/Help.svelte';
  import Krank from '../sheets/Krank.svelte';

  const me = $derived(G.me), my = $derived(G.calc.per[me.id]);
  const waiting = $derived(S.tasks.filter(t => t.proposed_by === me.id));
  let push = $state(pushOn()), install = $state(false);
  async function notif() {
    if (await tryDo(enablePush)) { push = true; toast('Benachrichtigungen sind an. Gleich kommt eine Test-Nachricht.'); }
  }
</script>

{#snippet item(icon, title, sub, onclick)}
  <button class="row" {onclick}>
    <span class="icb"><Icon name={icon} /></span>
    <span class="grow"><b>{title}</b>{#if sub}<small>{sub}</small>{/if}</span>
    <Icon name="chevron-right" />
  </button>
{/snippet}

<div class="narrow">
  <section class="card">
    <div class="row">
      <span class="ava xl">{me.emoji}</span>
      <div class="grow"><h1>{me.name}</h1><span class="chip c-brand" style="margin-top:4px"><Icon name={me.role === 'admin' ? 'shield-check' : 'user'} size={14} />{ROLES[me.role]}</span></div>
    </div>
    <div class="pring">
      <div><Rings white={my.ring} gold={my.ring == null || my.ring >= 1 ? my.goldH : 0} size={76} sub="heute" /></div>
      {#if G.plan}<div><Rings white={my.q7?.pct == null ? null : my.q7.pct / 100} gold={my.gold7} size={76} sub="7 Tage" bad={G.rot} /></div>{/if}
      <div class="pfacts">
        <span><Icon name="flame" size={14} />Serie {my.streak} {my.streak === 1 ? 'Tag' : 'Tage'}</span>
        <span><Icon name="ticket" size={14} />{my.joker} {my.joker === 1 ? 'Joker' : 'Joker'}</span>
        {#if my.gold7 > 0}<span class="gold"><Icon name="sparkles" size={14} />{Math.round(100 * my.gold7)} % des Golds (7 Tage)</span>{/if}
      </div>
    </div>
    {#if G.plan && my.dutyWeek?.total}<p class="hint">Diese Woche {my.dutyWeek.done} von {my.dutyWeek.total} Diensten erledigt.</p>{/if}
  </section>

  <section class="card list">
    {#if !my.krank && krankWartet(me.id)}
      {@render item('clock', 'Krankmeldung wird geprüft', 'Abgeschickt. Noch nicht krankgeschrieben, bis alle Admins zugestimmt haben', () => open(Krank))}
    {:else}
      {@render item('thermometer', my.krank ? 'Du bist krank gemeldet' : 'Krank melden', my.krank ? 'Gute Besserung! Antippen für „wieder gesund“' : 'Deine Dienste gehen an die anderen, die Serie bleibt', () => open(Krank))}
    {/if}
    {@render item('circle-help', 'So funktioniert der Putzplan', 'Ringe, Gold, Joker, Serie', () => open(Help))}
    {@render item('history', 'Mein Verlauf', 'Alles Erledigte, Gold und Strafen', () => open(Points))}
    {@render item('smile', 'Mein Emoji & Emoji-Regen', `${me.emoji} · ${me.rain || 'Standard-Regen'}`, () => open(EmojiEdit))}
    {@render item('bell', 'Benachrichtigungen', push ? 'Sind an. Antippen für eine Test-Nachricht.' : isIOS && !isStandalone() ? 'Erst die App auf den Home-Bildschirm legen' : 'Waschtag, Tagesziel, Reaktionen, Belohnungen', notif)}
    {@render item('lightbulb', 'Aufgabe vorschlagen', waiting.length ? `Wartet auf OK: ${waiting.map(t => t.title).join(', ')}` : 'Fehlt etwas im Plan? Geht an die Admins.', () => open(TaskEdit))}
  </section>

  {#if G.admin}
    <section class="card list">
      {@render item('settings', 'Verwaltung', 'Aufgaben, Familie, Regeln, Protokoll', () => { S.tab = 'verwaltung'; scrollTo(0, 0); })}
      {@render item('qr-code', 'Familie einladen', 'Einladungslink und QR-Code', () => open(Invite))}
    </section>
  {/if}

  <section class="card list">
    {@render item('monitor-smartphone', 'App aufs Handy legen', 'Wie eine echte App auf dem Startbildschirm', () => (install = !install))}
    {#if install}<p class="hint" style="margin:0 0 10px">iPhone: Teilen-Knopf, dann „Zum Home-Bildschirm“. Android: Menü mit den drei Punkten, dann „App installieren“.</p>{/if}
    {@render item('users', 'Person wechseln', 'Jemand anders nutzt dieses Gerät', () => tryDo(switchPerson))}
    {@render item('log-out', 'Gerät abmelden', 'Die Daten der Familie bleiben erhalten', () => confirm('Dieses Gerät abmelden? Zum Wiederkommen brauchst du den Einladungslink.') && tryDo(leave))}
  </section>
  <p class="sub center">Putzplan Version 3{S.version && S.version !== 'dev' ? ` · Stand ${S.version}` : ''}</p>
</div>
