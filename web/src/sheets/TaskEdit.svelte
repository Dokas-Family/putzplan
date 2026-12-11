<script>
  // Aufgabe anlegen oder ändern (Admins). Alle anderen schlagen damit eine neue Aufgabe vor.
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import { S, G, put, del } from '../lib/store.svelte.js';
  import { toast, tryDo } from '../lib/ui.svelte.js';
  import { allRooms, roomOf, ROOM_ICONS } from '../lib/rooms.js';
  import { FREQ, DAYS, DAYS_SHORT, ptsOf } from '../../../shared/logic.js';
  let { task = null, close } = $props();
  // svelte-ignore state_referenced_locally
  const admin = G.admin, isNew = !task;
  // svelte-ignore state_referenced_locally
  let f = $state({ title: '', room: 'Wohnzimmer', freq: 'daily', day: 1, minutes: 5, leicht: false, kinder: false, per_person: false, active: true, pflicht: true, bonus: 0, ...(task || {}), points: task ? ptsOf(task) : 3 });
  let newRoom = $state(false), roomName = $state(''), roomIcon = $state('house');
  const rooms = $derived(allRooms(S.tasks, S.settings));

  async function save() {
    if (!f.title.trim()) return toast('Was ist zu tun?');
    const room = newRoom ? roomName.trim() : f.room;
    if (!room) return toast('Wie heißt der Bereich?');
    const ok = await tryDo(async () => {
      if (newRoom && admin) await put('/settings', { rooms: { ...S.settings.rooms, [room]: roomIcon } });
      if (f.freq === 'tage' && !f.day) throw new Error('Bitte mindestens einen Tag wählen');
      await put('/tasks/' + (task?.id || crypto.randomUUID()), { ...f, room, day: ['weekly', 'monthly', 'tage'].includes(f.freq) ? f.day : 0 });
    });
    if (ok) { toast(admin ? 'Gespeichert' : 'Vorschlag ist raus. Danke!'); close(); }
  }
  async function remove() {
    if (confirm('Aufgabe löschen? Alte Einträge und Fotos bleiben erhalten.') && (await tryDo(() => del('/tasks/' + task.id)))) close();
  }
</script>

<Head title={isNew ? (admin ? 'Neue Aufgabe' : 'Aufgabe vorschlagen') : 'Aufgabe bearbeiten'} {close} />
{#if !admin}<p class="sub">Dein Vorschlag geht an die Admins. Sobald er angenommen ist, taucht er bei allen auf.</p>{/if}
<label class="f" for="t-title">Aufgabe</label>
<input id="t-title" class="inp" bind:value={f.title} maxlength="120" placeholder="Was ist zu tun?" />

<label class="f" for="t-room">Bereich</label>
{#if newRoom}
  <div class="row">
    <input class="inp" bind:value={roomName} maxlength="40" placeholder="z. B. Keller, Balkon, Gartenhaus" />
    <button class="icb" onclick={() => (newRoom = false)} aria-label="Doch nicht"><Icon name="x" size={16} /></button>
  </div>
  {#if admin}
    <div class="pick" style="margin-top:8px">
      {#each ROOM_ICONS as i (i)}<button class:on={roomIcon === i} onclick={() => (roomIcon = i)} aria-label={i}><Icon name={i} /></button>{/each}
    </div>
  {/if}
{:else}
  <div class="row">
    <select id="t-room" class="inp" bind:value={f.room}>{#each rooms as r (r)}<option>{r}</option>{/each}</select>
    <button class="btn sec sm" onclick={() => (newRoom = true)}><Icon name="plus" size={16} />Neu</button>
  </div>
{/if}

<label class="f" for="t-freq">Wie oft?</label>
<select id="t-freq" class="inp" bind:value={f.freq}>{#each Object.entries(FREQ) as [k, v] (k)}<option value={k}>{v}</option>{/each}</select>
{#if f.freq === 'tage'}
  <p class="f">An welchen Tagen?</p>
  <div class="pick">
    {#each [1, 2, 3, 4, 5, 6, 7] as i (i)}
      {@const bit = 1 << (i - 1)}
      <button class:on={(+f.day || 0) & bit} onclick={() => (f.day = ((+f.day || 0) & 127) ^ bit)}>{DAYS_SHORT[i]}</button>
    {/each}
  </div>
{:else if f.freq === 'weekly'}
  <label class="f" for="t-day">An welchem Tag?</label>
  <select id="t-day" class="inp" bind:value={f.day}>{#each [1, 2, 3, 4, 5, 6, 7] as i (i)}<option value={i}>{DAYS[i]}</option>{/each}</select>
{:else if f.freq === 'einmal'}
  <label class="f" for="t-ab">Ab wann? (leer heißt ab sofort)</label>
  <input id="t-ab" class="inp" type="date" value={+f.day > 20000000 ? `${String(f.day).slice(0, 4)}-${String(f.day).slice(4, 6)}-${String(f.day).slice(6, 8)}` : ''} oninput={ev => (f.day = ev.currentTarget.value ? +ev.currentTarget.value.replaceAll('-', '') : 0)} />
  <p class="hint" style="margin-top:6px">Ist ab dann offen, bis jemand sie erledigt. Danach verschwindet sie von selbst (unter „Aufgaben“ lässt sie sich wieder einschalten).</p>
{:else if f.freq === 'monthly'}
  <label class="f" for="t-day">Ab welchem Tag im Monat? (1 bis 28)</label>
  <input id="t-day" class="inp" type="number" min="1" max="28" bind:value={f.day} />
{/if}

<div class="row" style="gap:12px">
  <div class="grow"><label class="f" for="t-pts">Wert</label><input id="t-pts" class="inp" type="number" min="1" max="30" bind:value={f.points} /></div>
  <div class="grow"><label class="f" for="t-min">Dauer (Minuten)</label><input id="t-min" class="inp" type="number" min="1" max="240" bind:value={f.minutes} /></div>
</div>
<p class="hint" style="margin-top:6px">Wert nach Anstrengung und Ekel-Faktor, nicht nur nach Zeit. Bei Extras bestimmt er, wie viel Gold es gibt. Niemand sieht die Zahl.</p>
{#if !f.per_person}
  <p class="f">Dienst oder Extra?</p>
  <div class="seg" style="margin-bottom:4px">
    <button class:on={f.pflicht} onclick={() => (f.pflicht = true)}><Icon name="calendar-check" size={16} /> Dienst</button>
    <button class:on={!f.pflicht} onclick={() => (f.pflicht = false)}><Icon name="sparkles" size={16} /> Extra</button>
  </div>
  <p class="hint" style="margin-top:0">{f.pflicht ? 'Muss gemacht werden. Der Dienstplan gibt es jeden Tag reihum jemandem.' : 'Freiwilliger Kleinkram, bringt Gold.'}</p>
  <p class="f">Extra-Gold obendrauf</p>
  <div class="seg" style="margin-bottom:4px">
    {#each [[0, 'Keins'], [5, 'Etwas'], [10, 'Viel'], [20, 'Sehr viel']] as [v, l] (v)}<button class:on={(+f.bonus || 0) === v} onclick={() => (f.bonus = v)}>{l}</button>{/each}
  </div>
  <p class="hint" style="margin-top:0">Für besondere Aufgaben, z. B. vor Besuch. Gibt es auch bei Diensten.</p>
{/if}
<label class="chk"><input type="checkbox" bind:checked={f.leicht} />Leicht, können auch Kinder</label>
<label class="chk"><input type="checkbox" bind:checked={f.kinder} />Nur die Kleinen (z. B. Böden)</label>
<label class="chk"><input type="checkbox" bind:checked={f.per_person} />Jeder macht das für sich (z. B. eigenes Zimmer)</label>
{#if admin}<label class="chk"><input type="checkbox" bind:checked={f.active} />Aktiv</label>{/if}

<div class="quick" style="margin-top:6px">
  {#if !isNew && admin}<button class="btn sec" onclick={remove}><Icon name="trash-2" size={16} />Löschen</button>{/if}
  <button class="btn" onclick={save}>{admin ? 'Speichern' : 'Vorschlagen'}</button>
</div>
