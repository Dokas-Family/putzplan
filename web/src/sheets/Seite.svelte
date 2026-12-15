<script>
  // Eine Seite des Servers im Vollbild-Rahmen (für eigene Zusätze, die nicht zur App gehören).
  // Die Seite schließt sich selbst, indem sie dem Fenster { zu: true } schickt.
  let { src, close } = $props();
  let el = $state();
  $effect(() => {
    const on = e => { if (e.origin === location.origin && e.source === el?.contentWindow && e.data?.zu) close(); };
    addEventListener('message', on);
    return () => removeEventListener('message', on);
  });
</script>

<div class="seite"><iframe bind:this={el} {src} title="Seite"></iframe></div>

<style>
  .seite { position: fixed; inset: 0; z-index: 45; background: #06050c; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
</style>
