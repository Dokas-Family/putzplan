<script>
  // Ein Dialog für die schnellen Admin-Aktionen: belohnen, abmahnen, frei geben, zuweisen, Durchsage.
  import Head from '../parts/Head.svelte';
  import { S, G, post, mName } from '../lib/store.svelte.js';
  import { toast, rain, tryDo, voteMsg } from '../lib/ui.svelte.js';
  let { kind, member = null, task = null, close } = $props();
  // svelte-ignore state_referenced_locally
  const K = {
    bonus: { title: 'Gold geben', btn: 'ok', pts: 6, label: 'Warum?', ph: 'z. B. Ohne Meckern die Küche gerettet', go: 'Gold geben' },
    warn: { title: 'Abmahnung', btn: 'bad', pts: 6, label: 'Warum?', ph: 'z. B. Töpfe wieder stehen gelassen', go: 'Abmahnen' },
    frei: { title: 'Frei geben', btn: 'info', when: true, label: 'Warum? (optional)', ph: 'z. B. Hat gestern die ganze Küche alleine gemacht', go: 'Frei geben' },
    assign: { title: 'Aufgabe zuweisen', btn: '', pts: 4, label: 'Aufgabe', ph: 'Was ist zu tun?', go: 'Zuweisen' },
    durchsage: { title: 'Durchsage an alle', btn: '', all: true, label: 'Nachricht', ph: 'z. B. Um 17 Uhr kommt Besuch, bitte Wohnzimmer!', go: 'Senden' },
  }[kind];
  // svelte-ignore state_referenced_locally
  let who = $state(member), when = $state(0), pts = $state(K.pts || 0), text = $state('');

  async function go() {
    if (!K.all && !who) return toast('Für wen?');
    if (!text.trim() && kind !== 'frei' && !task) return toast(kind === 'assign' ? 'Was ist zu tun?' : kind === 'durchsage' ? 'Die Nachricht ist leer' : 'Bitte einen Grund angeben');
    let res;
    const ok = await tryDo(async () => {
      if (kind === 'durchsage') { res = await post('/announce', { text }); if (res.durchsagen) S.durchsagen = res.durchsagen; return; }
      if (kind === 'assign') return task ? post(`/tasks/${task.id}/assign`, { member_id: who }) : post('/entries/adhoc', { kind: 'assign', member_id: who, title: text, points: pts });
      res = await post('/entries/reward', { kind, member_id: who, points: pts, reason: text, when });
    });
    if (!ok) return;
    if (res?.abstimmung && !res.angenommen) { toast(voteMsg(res), 5000); return close(true); }
    if (kind === 'bonus') rain('⭐🌟🏆💖');
    toast({ bonus: `${mName(who)} bekommt Gold`, warn: `Abmahnung an ${mName(who)}, kostet Gold`, frei: `${mName(who)} hat ${['heute', 'morgen', 'übermorgen'][when]} frei`, assign: `${mName(who)} hat es jetzt auf der Liste`, durchsage: `Durchsage ist raus: ${res?.an} Personen sehen sie beim nächsten Öffnen als Fenster, ${res?.push} davon bekommen auch eine Benachrichtigung.` }[kind], kind === 'durchsage' ? 7000 : undefined);
    close(true);
  }
</script>

<Head title={K.title} {close} />
{#if K.all}
  <p class="sub">Geht als Benachrichtigung an alle Handys und liegt in der App als Fenster, bis jede Person „Gelesen“ getippt hat.</p>
  {#if S.durchsagen.length}
    <div class="vi"><b>Zuletzt</b><ul>{#each S.durchsagen.slice(0, 4) as d (d.id)}{@const offen = G.active.filter(m => m.id !== d.from_id && !d.gelesen?.[m.id])}<li>„{d.text.slice(0, 60)}“ · {offen.length ? `noch nicht gelesen: ${offen.map(m => m.name).join(', ')}` : 'alle haben gelesen'}</li>{/each}</ul></div>
  {/if}
{:else}
  <p class="f">Für wen?</p>
  <div class="pick">{#each G.active as m (m.id)}<button class:on={who === m.id} onclick={() => (who = m.id)}>{m.emoji} {m.name}</button>{/each}</div>
{/if}
{#if K.when}
  <p class="f">Wann?</p>
  <div class="pick">{#each ['Heute', 'Morgen', 'Übermorgen'] as w, i (w)}<button class:on={when === i} onclick={() => (when = i)}>{w}</button>{/each}</div>
  <p class="hint">An dem Tag zählen keine Dienste, die Serie bleibt.</p>
{/if}
{#if task}
  <p class="f">Aufgabe</p>
  <p><b>{task.title}</b></p>
  <p class="hint" style="margin-top:0">Steht danach bei der Person unter „Meins“ und ist für die anderen vergeben.</p>
{:else}
  {#if K.pts}
    <p class="f">{kind === 'assign' ? 'Wie groß ist die Aufgabe?' : kind === 'warn' ? 'Wie viel Gold kostet es?' : 'Wie viel Gold?'}</p>
    <div class="pick">{#each (kind === 'assign' ? [[2, 'Klein, ~10 Min'], [4, 'Mittel, ~20 Min'], [8, 'Groß, ~40 Min']] : [[3, 'Wenig'], [6, 'Mittel'], [12, 'Viel']]) as [v, l] (v)}<button class:on={pts === v} onclick={() => (pts = v)}>{l}</button>{/each}</div>
  {/if}
  <label class="f" for="a-text">{K.label}</label>
  <input id="a-text" class="inp" bind:value={text} maxlength="160" placeholder={K.ph} onkeydown={e => e.key === 'Enter' && go()} />
{/if}
<button class="btn wide {K.btn}" style="margin-top:16px" onclick={go}>{K.go}</button>
