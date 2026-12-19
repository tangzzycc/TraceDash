const observers = new WeakMap();

export function rangeToMs(rangeStr) {
  const map = { "5m": 5 * 60_000, "15m": 15 * 60_000, "1h": 3_600_000, "6h": 6 * 3_600_000 };
  return map[rangeStr] || 15 * 60_000;
}

export function insertDataGaps(points, maxGapMs = 15_000) {
  if (!points || points.length < 2) return points || [];
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (curr[0] - prev[0] > maxGapMs) {
      out.push([prev[0] + 1, null]);
    }
    out.push(curr);
  }
  return out;
}

export function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    text: v("--text", "#f4f4f6"),
    textSec: v("--text-secondary", "#d4d4dc"),
    label: v("--chart-label", "#9494a4"),
    axis: v("--chart-axis", "rgba(255,255,255,0.14)"),
    grid: v("--chart-grid", "rgba(255,255,255,0.07)"),
    tooltipBg: v("--chart-tooltip-bg", "rgba(18,18,24,0.96)"),
    border: v("--border-strong", "rgba(255,255,255,0.16)"),
    fontMono: v("--font-mono", '"Maple Mono", monospace'),
    fontSans: v("--font-sans", "system-ui, sans-serif"),
  };
}

function buildAxisStyle(th) {
  return {
    axisLine: { lineStyle: { color: th.axis } },
    axisTick: { show: false },
    axisLabel: { color: th.label, fontSize: 11.5, fontFamily: th.fontMono, hideOverlap: true },
    splitLine: { lineStyle: { color: th.grid, type: "dashed" } },
  };
}

function fmtClock(tsMs) {
  const d = new Date(tsMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function initChart(el, group = null) {
  if (!el || !window.echarts) return null;
  const existing = window.echarts.getInstanceByDom(el);
  const chart = existing || window.echarts.init(el);
  if (group) {
    chart.group = group;
    window.echarts.connect(group);
  }
  if (!observers.has(el) && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0 && !chart.isDisposed()) {
        requestAnimationFrame(() => {
          if (!chart.isDisposed()) chart.resize();
        });
      }
    });
    ro.observe(el);
    observers.set(el, ro);
  }
  return chart;
}

export function disposeChartsIn(root) {
  if (!root || !window.echarts) return;
  root.querySelectorAll(".chart-box, .chart-box-tall, .chart-box-sm").forEach((el) => {
    const ro = observers.get(el);
    if (ro) {
      ro.disconnect();
      observers.delete(el);
    }
    const inst = window.echarts.getInstanceByDom(el);
    if (inst && !inst.isDisposed()) inst.dispose();
  });
}

export function resizeChart(chart) {
  if (!chart || chart.isDisposed()) return;
  requestAnimationFrame(() => {
    if (!chart.isDisposed()) chart.resize();
  });
}

export function setTimeSeriesOption(chart, seriesList, yUnit = "", extra = {}) {
  if (!chart) return;
  const th = getThemeColors();
  const axisStyle = buildAxisStyle(th);
  const maxGapMs = extra.maxGapMs ?? 15_000;
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      textStyle: { fontFamily: th.fontSans },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: th.tooltipBg,
        borderColor: th.border,
        textStyle: { color: th.text, fontSize: 12, fontFamily: th.fontMono },
      },
      legend: {
        bottom: 0,
        left: "center",
        type: "scroll",
        itemWidth: 12,
        itemHeight: 3,
        icon: "rect",
        pageIconColor: th.label,
        textStyle: { color: th.label, fontSize: 11.5, fontFamily: th.fontSans },
      },
      grid: { top: 14, right: 16, bottom: 34, left: 10, containLabel: true },
      xAxis: {
        type: "time",
        min: extra.xMin ?? null,
        max: extra.xMax ?? null,
        ...axisStyle,
        splitLine: { show: false },
        axisLabel: {
          color: th.label,
          fontSize: 11,
          fontFamily: th.fontMono,
          hideOverlap: true,
          formatter: (val) => fmtClock(val),
        },
      },
      yAxis: {
        type: "value",
        min: extra.min ?? 0,
        max: extra.max ?? null,
        ...axisStyle,
        axisLabel: {
          color: th.label,
          fontSize: 11,
          fontFamily: th.fontMono,
          formatter: (v) => (yUnit ? `${v}${yUnit}` : `${v}`),
        },
      },
      series: seriesList.map((s) => ({
        name: s.name,
        type: s.type || "line",
        stack: s.stack || undefined,
        step: s.step || undefined,
        smooth: s.smooth ?? false,
        connectNulls: false,
        showSymbol: false,
        areaStyle: s.area ? { opacity: s.stack ? 0.34 : 0.12 } : undefined,
        itemStyle: s.color ? { color: s.color } : undefined,
        lineStyle: {
          width: 1.9,
          type: s.dashed ? "dashed" : "solid",
          ...(s.color ? { color: s.color } : {}),
        },
        data: insertDataGaps(s.data || [], maxGapMs),
      })),
    },
    true
  );
  resizeChart(chart);
}

export function setDualAxisOption(chart, leftSeries, rightSeries, leftUnit = "", rightUnit = "", opts = {}) {
  if (!chart) return;
  const th = getThemeColors();
  const axisStyle = buildAxisStyle(th);
  const maxGapMs = opts.maxGapMs ?? 15_000;
  const all = [
    ...leftSeries.map((s) => ({ ...s, yAxisIndex: 0 })),
    ...rightSeries.map((s) => ({ ...s, yAxisIndex: 1 })),
  ];
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      textStyle: { fontFamily: th.fontSans },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: th.tooltipBg,
        borderColor: th.border,
        textStyle: { color: th.text, fontSize: 12, fontFamily: th.fontMono },
      },
      legend: {
        bottom: 0,
        left: "center",
        type: "scroll",
        itemWidth: 12,
        itemHeight: 3,
        icon: "rect",
        textStyle: { color: th.label, fontSize: 11.5, fontFamily: th.fontSans },
      },
      grid: { top: 14, right: 14, bottom: 34, left: 10, containLabel: true },
      xAxis: {
        type: "time",
        min: opts.xMin ?? null,
        max: opts.xMax ?? null,
        ...axisStyle,
        splitLine: { show: false },
        axisLabel: {
          color: th.label,
          fontSize: 11,
          fontFamily: th.fontMono,
          hideOverlap: true,
          formatter: (val) => fmtClock(val),
        },
      },
      yAxis: [
        {
          type: "value",
          min: 0,
          max: opts.leftMax ?? null,
          ...axisStyle,
          axisLabel: {
            color: th.label,
            fontSize: 11,
            fontFamily: th.fontMono,
            formatter: (v) => (leftUnit ? `${v}${leftUnit}` : `${v}`),
          },
        },
        {
          type: "value",
          min: 0,
          max: opts.rightMax ?? null,
          ...axisStyle,
          splitLine: { show: false },
          axisLabel: {
            color: th.label,
            fontSize: 11,
            fontFamily: th.fontMono,
            formatter: (v) => (rightUnit ? `${v}${rightUnit}` : `${v}`),
          },
        },
      ],
      series: all.map((s) => ({
        name: s.name,
        type: s.type || "line",
        yAxisIndex: s.yAxisIndex,
        step: s.step || undefined,
        connectNulls: false,
        showSymbol: false,
        areaStyle: s.area ? { opacity: 0.12 } : undefined,
        itemStyle: s.color ? { color: s.color } : undefined,
        lineStyle: {
          width: 1.9,
          type: s.dashed ? "dashed" : "solid",
          ...(s.color ? { color: s.color } : {}),
        },
        data: insertDataGaps(s.data || [], maxGapMs),
      })),
    },
    true
  );
  resizeChart(chart);
}

export function setBarOption(chart, labels, values, yUnit = "", color = "#38bdf8") {
  if (!chart) return;
  const th = getThemeColors();
  const axisStyle = buildAxisStyle(th);
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      textStyle: { fontFamily: th.fontSans },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: th.tooltipBg,
        borderColor: th.border,
        textStyle: { color: th.text, fontSize: 12, fontFamily: th.fontMono },
      },
      grid: { top: 14, right: 14, bottom: 24, left: 10, containLabel: true },
      xAxis: { type: "category", data: labels, ...axisStyle, splitLine: { show: false } },
      yAxis: {
        type: "value",
        ...axisStyle,
        axisLabel: {
          color: th.label,
          fontSize: 10.5,
          fontFamily: th.fontMono,
          formatter: (v) => (yUnit ? `${v}${yUnit}` : `${v}`),
        },
      },
      series: [{ type: "bar", data: values, barMaxWidth: 16, itemStyle: { color, borderRadius: [3, 3, 0, 0] } }],
    },
    true
  );
  resizeChart(chart);
}

export function setCategoryBarOption(chart, categories, palette) {
  if (!chart) return;
  const th = getThemeColors();
  const axisStyle = buildAxisStyle(th);
  const sorted = [...categories].reverse();
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      textStyle: { fontFamily: th.fontSans },
      tooltip: {
        trigger: "axis",
        confine: true,
        axisPointer: { type: "shadow" },
        backgroundColor: th.tooltipBg,
        borderColor: th.border,
        textStyle: { color: th.text, fontSize: 12, fontFamily: th.fontMono },
      },
      grid: { top: 10, right: 96, bottom: 24, left: 10, containLabel: true },
      xAxis: {
        type: "value",
        splitNumber: 4,
        ...axisStyle,
        axisLabel: {
          color: th.label,
          fontSize: 10.5,
          fontFamily: th.fontMono,
          hideOverlap: true,
          formatter: (v) => `${v} ms`,
        },
      },
      yAxis: {
        type: "category",
        data: sorted.map((c) => c.category),
        ...axisStyle,
        splitLine: { show: false },
        axisLabel: {
          color: th.textSec,
          fontSize: 11.5,
          fontFamily: th.fontMono,
          width: 165,
          overflow: "truncate",
        },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 18,
          data: sorted.map((c) => ({
            value: c.total_ms,
            itemStyle: { color: palette[c.category] || "#38bdf8", borderRadius: [0, 4, 4, 0] },
          })),
          label: {
            show: true,
            position: "right",
            distance: 8,
            color: th.label,
            fontSize: 11,
            fontFamily: th.fontMono,
            formatter: (p) => {
              const item = sorted[p.dataIndex];
              return `${item.total_ms.toFixed(1)}ms · ${item.pct_of_gpu_busy.toFixed(1)}%`;
            },
          },
        },
      ],
    },
    true
  );
  resizeChart(chart);
}

export function fmtGiB(bytes) {
  if (bytes == null) return "—";
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
