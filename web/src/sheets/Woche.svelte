<script>
  // Wochenübersicht: wer welchen Tag wie viel von seinen Diensten erledigt hat, mit Quote (7 und 30 Tage).
  import * as L from '../../../shared/logic.js';
  import Icon from '../parts/Icon.svelte';
  import Head from '../parts/Head.svelte';
  import { S, G } from '../lib/store.svelte.js';
  let { close } = $props();
  const st = $derived({ entries: S.entries });
  const today = $derived(new Date(S.now));
  const rows = $derived(G.active.map(m => ({ m, q7: L.quote(st, m.id, today, 7), q30: L.quote(st, m.id, today, 30), rot: !!S.sperren[m.id] }))
    .filter(r => r.q30.soll > 0)
    .sort((a, b) => (a.q7.pct ?? 101) - (b.q7.pct ?? 101)));
  const days = $derived(rows[0]?.q7.tage.map(t => t.k) || []);
  const farbe = t => (!t.soll ? '' : t.ist >= t.soll ? 'ok' : t.ist === 0 ? 'bad' : 'warn');
  const kurz = k => L.DAYS_SHORT[L.isoDay(L.fromKey(k))];
  const num = n => String(n).replace('.', ',');
</script>

<Head title="Quote der Woche" {close} />
{#if rows.length}
  <div class="qtab">
    <div class="qr qh"><span class="qn"></span>{#each days as k (k)}<span>{kurz(k)}</span>{/each}<span class="qp">7 T.</span><span class="qp">30 T.</span></div>
    {#each rows as r (r.m.id)}
      <div class="qr">
        <span class="qn">{r.m.name}{#if r.rot} <Icon name="lock" size={11} />{/if}</span>
        {#each r.q7.tage as t (t.k)}<span class="qc {farbe(t)}">{t.soll ? `${num(t.ist)}/${t.soll}` : '–'}</span>{/each}
        <span class="qp c-{L.quoteFarbe(r.q7.pct)}"><b>{r.q7.pct ?? '–'}{r.q7.pct != null ? ' %' : ''}</b></span>
        <span class="qp c-{L.quoteFarbe(r.q30.pct)}">{r.q30.pct ?? '–'}{r.q30.pct != null ? ' %' : ''}</span>
      </div>
    {/each}
  </div>
  <div class="list" style="margin-top:8px">
    {#each rows.filter(r => r.q7.verpasst || r.q7.abgegeben || r.q7.abgelehnt || r.q7.teilweise) as r (r.m.id)}
      <small class="hint" style="display:block;margin:2px 0">{r.m.name}: {[r.q7.verpasst && `${r.q7.verpasst} verpasst`, r.q7.teilweise && `${r.q7.teilweise} nur teilweise`, r.q7.abgegeben && `${r.q7.abgegeben} abgegeben`, r.q7.abgelehnt && `${r.q7.abgelehnt} abgelehnt`].filter(Boolean).join(', ')}</small>
    {/each}
  </div>
{:else}
  <p class="empty">Noch keine Dienste.</p>
{/if}
<p class="hint">Erledigt zählt voll, „nur teilweise“ halb, verpasst, abgegeben und abgelehnt nichts. Frei und krank zählen nicht. Unter {L.QUOTE.rot} % ist man rot: keine Extras, kein Punkte-Einlösen, kein freier Tag, bis die Quote wieder bei {L.QUOTE.frei} % ist. Verpasste Dienste kommen am nächsten Tag zusätzlich zurück.</p>
