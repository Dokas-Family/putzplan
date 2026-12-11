<script>
  // Erscheint bei jedem Öffnen, solange Benachrichtigungen auf diesem Gerät aus sind. Sie sind Pflicht, ohne sie gibt es kein Claude.
  // Die eigentliche Frage des Handys darf erst nach einem Tipp kommen, deshalb der Knopf.
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import { enablePush } from '../lib/push.js';
  import { toast, tryDo } from '../lib/ui.svelte.js';
  let { kind, close, chat = false } = $props();
  let busy = $state(false);
  async function on() {
    busy = true;
    const ok = await tryDo(enablePush);
    if (ok) toast('Benachrichtigungen sind an. Gleich kommt eine Test-Nachricht.');
    close(ok ? 'an' : undefined);
  }
</script>

<Head title={kind === 'frage' ? 'Benachrichtigungen einschalten' : 'Benachrichtigungen sind aus'} {close} />
<p class="must"><Icon name="bell-ring" size={16} />{chat ? 'Claude gibt es nur mit Benachrichtigungen.' : 'Benachrichtigungen sind Pflicht. Ohne sie gibt es auch kein Claude.'}</p>
{#if kind === 'frage'}
  <p class="sub">Dann meldet sich der Putzplan von selbst: bei einer neuen Aufgabe für dich, am Waschtag, wenn dein Tagesziel noch offen ist, bei Reaktionen auf deine Fotos und bei Belohnungen.</p>
  <button class="btn wide" style="margin-top:14px" onclick={on} disabled={busy}><Icon name="bell" size={18} />Einschalten</button>
  <p class="hint">Dein Gerät fragt gleich noch einmal nach. Dort „Erlauben“ antippen.</p>
{:else if kind === 'ios'}
  <p class="sub">Auf dem iPhone gehen Benachrichtigungen nur, wenn der Putzplan als App auf dem Home-Bildschirm liegt:</p>
  <ol class="steps">
    <li>Unten auf den Teilen-Knopf tippen</li>
    <li>„Zum Home-Bildschirm“ wählen</li>
    <li>Den Putzplan von dort öffnen und einschalten</li>
  </ol>
  <button class="btn wide" onclick={() => close()}>Verstanden</button>
{:else}
  <p class="sub">Auf diesem Gerät sind Benachrichtigungen für den Putzplan gesperrt. Erlaube sie in den Einstellungen des Handys (Apps oder Browser, dann Benachrichtigungen) oder am PC über das Symbol links neben der Adresse. Danach unter „Ich“ auf „Benachrichtigungen“ tippen.</p>
  <button class="btn wide" style="margin-top:14px" onclick={() => close()}>Verstanden</button>
{/if}
{#if kind === 'frage'}<div class="row" style="justify-content:center;margin-top:6px"><button class="link" onclick={() => close()}>Gleich, ich frage nochmal</button></div>{/if}

<style>
  .steps { margin: 10px 0 14px; padding-left: 22px; font-weight: 700; }
  .steps li { padding: 3px 0; }
  .must { display: flex; gap: 8px; align-items: center; margin: 0 0 10px; padding: 10px 12px; border-radius: 12px; background: color-mix(in srgb, var(--bad) 10%, var(--card)); color: var(--bad); font-weight: 650; font-size: 14px; }
</style>
