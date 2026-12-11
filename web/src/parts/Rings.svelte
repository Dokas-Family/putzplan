<script>
  // Ringe (Felix, 11.12.2026): innen = eigene Dienste in Prozent, nach Stand gefärbt (grün, gelb, orange, rot),
  // außen Gold = Anteil an allen Extras der Familie. Den Goldring gibt es nur, wenn Gold da ist.
  // white: 0 bis 1 oder null (nichts zu tun), gold: 0 bis 1. bad färbt den Ring rot (Woche rot).
  let { white = null, gold = 0, size = 64, label = null, sub = '', bad = false, emoji = false } = $props();
  const sw = $derived(Math.max(4, Math.round(size / 11))), gw = $derived(Math.max(2.5, Math.round(size / 26)));
  const hasGold = $derived(gold > 0);
  const rg = $derived(size / 2 - gw / 2), rw = $derived(hasGold ? rg - gw / 2 - 2.5 - sw / 2 : size / 2 - sw / 2 - 1);
  const cg = $derived(2 * Math.PI * rg), cw = $derived(2 * Math.PI * rw);
  const pct = $derived(white == null ? null : Math.round(100 * white));
  // ab 90 % grün, ab 70 % gelb, ab 50 % orange, darunter rot
  const tone = $derived(bad ? 'rot' : pct == null ? '' : pct >= 90 ? 'gruen' : pct >= 70 ? 'gelb' : pct >= 50 ? 'orange' : 'rot');
</script>

<span class="rings" style="width:{size}px;height:{size}px">
  <svg width={size} height={size} aria-hidden="true">
    {#if hasGold}<circle cx={size / 2} cy={size / 2} r={rg} class="r-gbg" stroke-width={gw} /><circle cx={size / 2} cy={size / 2} r={rg} class="r-g" stroke-width={gw} stroke-dasharray="{Math.max(0.01, gold) * cg} {cg}" transform="rotate(-90 {size / 2} {size / 2})" />{/if}
    <circle cx={size / 2} cy={size / 2} r={rw} class="r-wbg {tone}" stroke-width={sw} />
    {#if white}<circle cx={size / 2} cy={size / 2} r={rw} class="r-w {tone}" stroke-width={sw} stroke-dasharray="{white * cw} {cw}" transform="rotate(-90 {size / 2} {size / 2})" />{/if}
  </svg>
  <span class="r-t" style="font-size:{Math.round(size / (emoji ? 2.6 : 4.6))}px">{label ?? (pct == null ? '–' : pct + '%')}{#if sub}<small>{sub}</small>{/if}</span>
</span>
