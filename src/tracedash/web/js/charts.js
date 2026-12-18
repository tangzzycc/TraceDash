const AXIS_STYLE = {
  axisLine: { lineStyle: { color: "#30363d" } },
  axisTick: { show: false },
  axisLabel: { color: "#8b949e", fontSize: 11, hideOverlap: true },
  splitLine: { lineStyle: { color: "rgba(48, 54, 61, 0.55)", type: "dashed" } },
};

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
  return chart;
}

export function setTimeSeriesOption(chart, seriesList, yUnit = "", extra = {}) {
  if (!chart) return;
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: "#161b22",
        borderColor: "#30363d",
        textStyle: { color: "#e6edf3", fontSize: 12 },
      },
      legend: {
        bottom: 0,
        left: "center",
        type: "scroll",
        itemWidth: 12,
        itemHeight: 3,
        icon: "rect",
        pageIconColor: "#8b949e",
        textStyle: { color: "#8b949e", fontSize: 11 },
      },
      grid: { top: 16, right: 14, bottom: 34, left: 10, containLabel: true },
      xAxis: {
        type: "time",
        ...AXIS_STYLE,
        splitLine: { show: false },
        axisLabel: {
          color: "#8b949e",
          fontSize: 10.5,
          hideOverlap: true,
          formatter: (val) => fmtClock(val),
        },
      },
      yAxis: {
        type: "value",
        min: extra.min ?? 0,
        max: extra.max ?? null,
        ...AXIS_STYLE,
        axisLabel: {
          color: "#8b949e",
          fontSize: 10.5,
          formatter: (v) => (yUnit ? `${v}${yUnit}` : `${v}`),
        },
      },
      series: seriesList.map((s) => ({
        name: s.name,
        type: s.type || "line",
        stack: s.stack || undefined,
        step: s.step || undefined,
        smooth: s.smooth ?? false,
        showSymbol: false,
        areaStyle: s.area ? { opacity: s.stack ? 0.42 : 0.14 } : undefined,
        itemStyle: s.color ? { color: s.color } : undefined,
        lineStyle: { width: 1.8, ...(s.color ? { color: s.color } : {}) },
        data: s.data || [],
      })),
    },
    true
  );
}

export function setDualAxisOption(chart, leftSeries, rightSeries, leftUnit = "", rightUnit = "", opts = {}) {
  if (!chart) return;
  const all = [
    ...leftSeries.map((s) => ({ ...s, yAxisIndex: 0 })),
    ...rightSeries.map((s) => ({ ...s, yAxisIndex: 1 })),
  ];
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: "#161b22",
        borderColor: "#30363d",
        textStyle: { color: "#e6edf3", fontSize: 12 },
      },
      legend: {
        bottom: 0,
        left: "center",
        type: "scroll",
        itemWidth: 12,
        itemHeight: 3,
        icon: "rect",
        textStyle: { color: "#8b949e", fontSize: 11 },
      },
      grid: { top: 16, right: 12, bottom: 34, left: 10, containLabel: true },
      xAxis: {
        type: "time",
        ...AXIS_STYLE,
        splitLine: { show: false },
        axisLabel: {
          color: "#8b949e",
          fontSize: 10.5,
          hideOverlap: true,
          formatter: (val) => fmtClock(val),
        },
      },
      yAxis: [
        {
          type: "value",
          min: 0,
          max: opts.leftMax ?? null,
          ...AXIS_STYLE,
          axisLabel: {
            color: "#8b949e",
            fontSize: 10.5,
            formatter: (v) => (leftUnit ? `${v}${leftUnit}` : `${v}`),
          },
        },
        {
          type: "value",
          min: 0,
          max: opts.rightMax ?? null,
          ...AXIS_STYLE,
          splitLine: { show: false },
          axisLabel: {
            color: "#8b949e",
            fontSize: 10.5,
            formatter: (v) => (rightUnit ? `${v}${rightUnit}` : `${v}`),
          },
        },
      ],
      series: all.map((s) => ({
        name: s.name,
        type: s.type || "line",
        yAxisIndex: s.yAxisIndex,
        step: s.step || undefined,
        showSymbol: false,
        areaStyle: s.area ? { opacity: 0.14 } : undefined,
        itemStyle: s.color ? { color: s.color } : undefined,
        lineStyle: {
          width: 1.8,
          type: s.dashed ? "dashed" : "solid",
          ...(s.color ? { color: s.color } : {}),
        },
        data: s.data || [],
      })),
    },
    true
  );
}

export function setBarOption(chart, labels, values, yUnit = "", color = "#3b82f6") {
  if (!chart) return;
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: "#161b22",
        borderColor: "#30363d",
        textStyle: { color: "#e6edf3", fontSize: 12 },
      },
      grid: { top: 14, right: 12, bottom: 24, left: 10, containLabel: true },
      xAxis: { type: "category", data: labels, ...AXIS_STYLE, splitLine: { show: false } },
      yAxis: {
        type: "value",
        ...AXIS_STYLE,
        axisLabel: {
          color: "#8b949e",
          fontSize: 10.5,
          formatter: (v) => (yUnit ? `${v}${yUnit}` : `${v}`),
        },
      },
      series: [{ type: "bar", data: values, barMaxWidth: 16, itemStyle: { color, borderRadius: [2, 2, 0, 0] } }],
    },
    true
  );
}

export function setCategoryBarOption(chart, categories, palette) {
  if (!chart) return;
  const sorted = [...categories].reverse();
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        confine: true,
        axisPointer: { type: "shadow" },
        backgroundColor: "#161b22",
        borderColor: "#30363d",
        textStyle: { color: "#e6edf3", fontSize: 12 },
      },
      grid: { top: 8, right: 48, bottom: 18, left: 10, containLabel: true },
      xAxis: {
        type: "value",
        ...AXIS_STYLE,
        axisLabel: { color: "#8b949e", fontSize: 10.5, formatter: "{value}ms" },
      },
      yAxis: {
        type: "category",
        data: sorted.map((c) => c.category),
        ...AXIS_STYLE,
        splitLine: { show: false },
        axisLabel: { color: "#c9d1d9", fontSize: 11 },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 18,
          data: sorted.map((c) => ({
            value: c.total_ms,
            itemStyle: { color: palette[c.category] || "#475569", borderRadius: [0, 3, 3, 0] },
          })),
          label: {
            show: true,
            position: "right",
            color: "#8b949e",
            fontSize: 10.5,
            formatter: (p) => `${sorted[p.dataIndex].pct_of_gpu_busy.toFixed(1)}%`,
          },
        },
      ],
    },
    true
  );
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
