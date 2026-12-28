<script lang="ts">
  let { count }: { count: number } = $props()

  const TARGET = 1_000_000
  const pct = $derived(Math.min((count / TARGET) * 100, 100))
  const pctDisplay = $derived(pct.toFixed(1))
</script>

<div
  style="width: 100%;"
  role="progressbar"
  aria-valuenow={count}
  aria-valuemin={0}
  aria-valuemax={TARGET}
  aria-label="Progress to one million beers"
>
  <div
    style="
      background-color: var(--color-bg-surface);
      border-radius: 9999px;
      height: 6px;
      overflow: hidden;
    "
  >
    <div
      style="
        height: 100%;
        width: {pct}%;
        background: linear-gradient(90deg, var(--color-beer-dark), var(--color-beer-amber));
        border-radius: 9999px;
        transition: width 1s ease-out;
        box-shadow: 2px 0 8px var(--color-beer-amber);
      "
    ></div>
  </div>
  <div
    style="
        display: flex;
        justify-content: space-between;
        margin-top: 0.375rem;
        font-family: var(--font-body);
        font-size: 0.72rem;
        color: var(--color-text-muted);
      "
  >
    <span>{pctDisplay}% complete</span>
  </div>
</div>
