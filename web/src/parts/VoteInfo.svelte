<script>
  // Eine Abstimmung im Detail: was sich genau ändert, Hintergrund und Claudes Einschätzung mit Risiko.
  import Icon from './Icon.svelte';
  import { S } from '../lib/store.svelte.js';
  let { a } = $props();
  const RISIKO = { niedrig: 'ok', mittel: 'warn', hoch: 'bad' };
  const EMPF = { 'dafür': ['ok', 'thumbs-up', 'eher dafür'], dagegen: ['bad', 'thumbs-down', 'eher dagegen'], unklar: ['info', 'circle-help', 'unklar'] };
</script>

{#if a.details?.was?.length}
  <div class="vi">
    <b>Was sich ändert</b>
    <ul>{#each a.details.was as x, i (i)}<li>{x}</li>{/each}</ul>
  </div>
{/if}
{#if a.claude}
  {@const e = EMPF[a.claude.empfehlung] || EMPF.unklar}
  <div class="vi claude">
    <div class="vi-h"><Icon name="sparkles" size={15} /><b>Claude meint</b><span class="chip c-{e[0]}"><Icon name={e[1]} size={13} />{e[2]}</span><span class="chip c-{RISIKO[a.claude.risiko] || 'info'}">Risiko {a.claude.risiko}</span></div>
    <p>{a.claude.begruendung}</p>
  </div>
{:else if S.claude && a.status === 'offen'}
  <p class="hint" style="margin:6px 0"><Icon name="sparkles" size={13} /> Claude schaut sich das gerade an …</p>
{/if}
{#if a.details?.hintergrund?.length}
  <details class="vi">
    <summary><b>Hintergrund</b></summary>
    <ul>{#each a.details.hintergrund as x, i (i)}<li>{x}</li>{/each}</ul>
  </details>
{/if}
