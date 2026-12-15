<script>
  // Admins: Anträge, die Claude im Chat gestellt hat, und Abstimmungen (Krank, frei, Regeln: gelten erst, wenn alle Admins zustimmen).
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import { S, G, post, mem, mName } from '../lib/store.svelte.js';
  import { open, toast, tryDo } from '../lib/ui.svelte.js';
  import ChatPhoto from './ChatPhoto.svelte';
  import Zoom from './Zoom.svelte';
  import VoteInfo from '../parts/VoteInfo.svelte';
  let { close } = $props();
  const list = $derived(G.openAntraege);
  const done = $derived(S.antraege.filter(a => a.status !== 'offen').slice(0, 5));
  const KIND = { bonus: 'Bonus', frei: 'Freier Tag', sonstiges: 'Sonstiges', meldung: 'Meldung von Claude', abstimmung: 'Abstimmung, alle Admins müssen zustimmen' };
  const admins = $derived(S.members.filter(m => m.role === 'admin' && m.active));
  // Freigabe (Admin unter Aufsicht): ein anderer Admin reicht, die Person selbst stimmt nicht mit
  const fg = a => !!a.vorschlag?.freigabe;
  const waehler = a => (fg(a) ? admins.filter(m => m.id !== a.by && m.id !== a.member_id) : admins);
  const darf = a => waehler(a).some(m => m.id === S.meId);
  const stimme = (a, id) => (a.stimmen && id in a.stimmen ? a.stimmen[id] : null);
  const what = a => (a.kind === 'abstimmung' ? a.reason : a.kind === 'bonus' ? 'Extra Gold' : a.kind === 'frei' ? `frei am ${new Date(a.day + 'T12:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}` : a.kind === 'meldung' ? 'Mogelversuch?' : 'Sonstiges');
  async function seen(a) {
    if (await tryDo(() => post(`/antraege/${a.id}/decide`, { accept: true }))) toast('Abgehakt');
    if (!G.openAntraege.length) close();
  }
  const proofPhoto = a => (a.proof?.startsWith('foto:') ? a.proof.slice(5) : null);
  const proofEntry = a => (a.proof?.startsWith('eintrag:') ? [...S.entries, ...S.older].find(e => e.id === a.proof.slice(8)) : null);
  async function decide(a, accept) {
    const note = accept ? '' : prompt('Kurz warum? (optional, sieht die Person)') ?? null;
    if (note === null) return;
    let r;
    if (await tryDo(async () => { r = await post(`/antraege/${a.id}/decide`, { accept, note }); })) {
      const st = r?.antrag?.status;
      toast(a.kind !== 'abstimmung' ? (accept ? 'Angenommen' : 'Abgelehnt') : st === 'angenommen' ? (fg(a) ? 'Freigegeben, gilt ab jetzt' : 'Alle sind dafür, gilt ab jetzt') : st === 'abgelehnt' ? 'Abgelehnt' : 'Deine Stimme zählt, die anderen fehlen noch');
    }
    if (!G.openAntraege.length) close();
  }
  // Doch zustimmen (Felix, 15.12.2026): Wer selbst dagegen war, kann das bis 14 Tage danach zurücknehmen
  const kannDoch = a => a.kind === 'abstimmung' && a.status === 'abgelehnt' && stimme(a, S.meId) === false && Date.now() - new Date(a.decided_at || a.created_at) < 14 * 864e5;
  async function doch(a) {
    if (!confirm(`Doch zustimmen?\n\n${a.reason}\n\nSind dann alle Admins dafür, gilt es sofort.`)) return;
    let r;
    if (await tryDo(async () => { r = await post(`/antraege/${a.id}/decide`, { accept: true }); })) {
      const st = r?.antrag?.status;
      toast(st === 'angenommen' ? 'Alle sind dafür, gilt ab jetzt' : st === 'offen' ? 'Deine Stimme ist geändert. Die anderen fehlen noch.' : 'Deine Stimme ist geändert. Es bleibt abgelehnt, weil noch jemand dagegen ist.', 5000);
    }
  }
</script>

<Head title="Anträge und Abstimmungen" {close} />
{#each list as a (a.id)}
  {@const ph = proofPhoto(a)}
  {@const en = proofEntry(a)}
  <div class="card antrag">
    <div class="row">
      <span class="ava sm">{mem(a.member_id)?.emoji || '🙂'}</span>
      <div class="grow">
        <b>{a.kind === 'abstimmung' ? what(a) : `${mName(a.member_id)}: ${what(a)}`}</b>
        <small>{fg(a) ? 'Freigabe, ein anderer Admin reicht' : KIND[a.kind]} · {a.kind === 'abstimmung' ? `von ${mName(a.by)} · ` : a.kind === 'meldung' ? `im Chat mit ${mName(a.by)} · ` : a.by && a.by !== a.member_id ? `beantragt von ${mName(a.by)} · ` : ''}{new Date(a.created_at).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</small>
      </div>
    </div>
    {#if a.kind === 'abstimmung'}
      <div class="row" style="flex-wrap:wrap;gap:6px;margin-top:8px">
        {#each waehler(a) as m (m.id)}
          {@const v = stimme(a, m.id)}
          <span class="chip {v === true ? 'c-ok' : v === false ? 'c-bad' : ''}"><Icon name={v === true ? 'thumbs-up' : v === false ? 'thumbs-down' : 'hourglass'} size={14} />{m.name}</span>
        {/each}
      </div>
    {:else}
      <p class="why">{a.reason}</p>
    {/if}
    {#if a.kind === 'abstimmung'}
      <VoteInfo {a} />
    {:else if ph}
      <button class="cphoto" onclick={() => open(ChatPhoto, { name: ph })}><img src="/photos/{ph}.t.jpg" alt="Beweisfoto" /></button>
    {:else if en}
      <button class="link" onclick={() => open(Zoom, { entry: en })}><Icon name="images" size={14} />Beweis: {en.title}</button>
    {:else if a.kind !== 'meldung'}
      <small class="late">Ohne Beweisfoto</small>
    {/if}
    {#if a.kind === 'abstimmung'}
      {#if !darf(a)}
        <p class="hint" style="margin:8px 0 0">Darüber entscheiden die anderen Admins. Bis dahin bleibt alles, wie es ist.</p>
      {:else if stimme(a, S.meId) === null}
        <div class="row" style="margin-top:10px;gap:8px">
          <button class="btn sec grow" onclick={() => decide(a, false)}><Icon name="thumbs-down" size={16} />Dagegen</button>
          <button class="btn ok grow" onclick={() => decide(a, true)}><Icon name="thumbs-up" size={16} />Zustimmen</button>
        </div>
      {:else}
        <p class="hint" style="margin:8px 0 0">Du hast {stimme(a, S.meId) ? 'zugestimmt' : 'dagegen gestimmt'}. {fg(a) ? '' : 'Es gilt erst, wenn alle Admins zugestimmt haben.'}</p>
      {/if}
    {:else if a.kind === 'meldung'}
      <p class="hint" style="margin:8px 0 0">Die Person sieht diese Meldung nicht. Den ganzen Chat findest du unter Claude › Alle Chats.</p>
      <div class="row" style="margin-top:10px"><button class="btn sec grow" onclick={() => seen(a)}><Icon name="check" size={16} />Gelesen, erledigt</button></div>
    {:else}
      <div class="row" style="margin-top:10px;gap:8px">
        <button class="btn sec grow" onclick={() => decide(a, false)}><Icon name="x" size={16} />Ablehnen</button>
        <button class="btn ok grow" onclick={() => decide(a, true)}><Icon name="check" size={16} />Annehmen</button>
      </div>
    {/if}
  </div>
{:else}
  <p class="sub">Keine offenen Anträge.</p>
{/each}
{#if done.length}
  <h2 style="margin-top:14px">Zuletzt entschieden</h2>
  {#each done as a (a.id)}
    <p class="sub">{a.status === 'angenommen' ? '✅' : a.status === 'erledigt' ? '👀' : '❌'} {a.kind === 'abstimmung' ? `${fg(a) ? 'Freigabe' : 'Abstimmung'}: ${a.reason}` : `${mName(a.member_id)}: ${what(a)} · ${a.reason}`}{a.kind === 'abstimmung' ? '' : a.decided_by ? ` (${mName(a.decided_by)})` : ''}</p>
    {#if kannDoch(a)}<button class="btn sec" style="margin:-2px 0 12px" onclick={() => doch(a)}><Icon name="rotate-ccw" size={15} />Doch zustimmen</button>{/if}
  {/each}
{/if}
