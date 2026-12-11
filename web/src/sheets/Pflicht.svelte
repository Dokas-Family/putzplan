<script>
  // Pflicht für Admins (Felix, 11.12.2026): Eine offene Abstimmung liegt über allem, bis man zugestimmt oder dagegen gestimmt hat.
  import Icon from '../parts/Icon.svelte';
  import VoteInfo from '../parts/VoteInfo.svelte';
  import { S, post, mem, mName } from '../lib/store.svelte.js';
  import { toast, tryDo } from '../lib/ui.svelte.js';
  let { a, rest = 0 } = $props();
  let note = $state(''), busy = $state(false);
  const fg = $derived(!!a.vorschlag?.freigabe);
  const admins = $derived(S.members.filter(m => m.role === 'admin' && m.active && (!fg || (m.id !== a.by && m.id !== a.member_id))));
  const stimme = id => (a.stimmen && id in a.stimmen ? a.stimmen[id] : null);
  async function vote(accept) {
    if (busy) return;
    busy = true;
    let r;
    const ok = await tryDo(async () => { r = await post(`/antraege/${a.id}/decide`, { accept, note: note.trim() }); });
    busy = false;
    if (!ok) return;
    note = '';
    const st = r?.antrag?.status;
    toast(st === 'angenommen' ? 'Angenommen, gilt ab jetzt' : st === 'abgelehnt' ? 'Abgelehnt' : 'Deine Stimme zählt, die anderen fehlen noch');
  }
</script>

<div class="pflicht">
  <div class="row" style="padding:0 0 6px">
    <span class="ava sm">{mem(a.member_id)?.emoji || '🙂'}</span>
    <div class="grow">
      <small class="late">{fg ? 'Freigabe: du entscheidest' : 'Abstimmung: deine Stimme fehlt'}{rest > 1 ? ` · noch ${rest - 1} weitere` : ''}</small>
      <h2 style="margin:2px 0">{a.reason}</h2>
      <small>von {mName(a.by)} · {new Date(a.created_at).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
    </div>
  </div>
  <VoteInfo {a} />
  <div class="row" style="flex-wrap:wrap;gap:6px;margin:8px 0">
    {#each admins as m (m.id)}
      {@const v = stimme(m.id)}
      <span class="chip {v === true ? 'c-ok' : v === false ? 'c-bad' : ''}"><Icon name={v === true ? 'thumbs-up' : v === false ? 'thumbs-down' : 'hourglass'} size={14} />{m.name}</span>
    {/each}
  </div>
  <input class="inp" bind:value={note} maxlength="200" placeholder="Kurz warum? (optional, sehen die anderen)" />
  <div class="row" style="gap:8px;margin-top:10px">
    <button class="btn bad grow" disabled={busy} onclick={() => vote(false)}><Icon name="thumbs-down" size={16} />Dagegen</button>
    <button class="btn ok grow" disabled={busy} onclick={() => vote(true)}><Icon name="thumbs-up" size={16} />Zustimmen</button>
  </div>
  <p class="hint">{fg ? 'Ein Ja oder Nein von dir entscheidet.' : 'Gilt erst, wenn alle Admins zugestimmt haben. Ein Nein reicht zum Ablehnen.'} Die App geht erst weiter, wenn du entschieden hast.</p>
</div>
