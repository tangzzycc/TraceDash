const DARK_AXIS = {
  axisLine: { lineStyle: { color: "#2b3b57" } },
  axisLabel: { color: "#8b9bb4", fontSize: 11 },
  splitLine: { lineStyle: { color: "rgba(35, 48, 71, 0.55)" } },
};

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

export function setTimeSeriesOption(chart, seriesList, yUnit = "") {
  if (!chart) return;
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        backgroundColor: "#0e1420",
        borderColor: "#2b3b57",
        textStyle: { color: "#e5edf8", fontSize: 12 },
      },
      legend: {
        top: 0,
        textStyle: { color: "#9fb0ca", fontSize: 11 },
      },
      grid: { left: 52, right: 18, top: 34, bottom: 26 },
      xAxis: { type: "time", ...DARK_AXIS },
      yAxis: {
        type: "value",
        name: yUnit,
        nameTextStyle: { color: "#8b9bb4", fontSize: 11 },
        ...DARK_AXIS,
      },
      series: seriesList.map((s) => ({
        name: s.name,
        type: s.type || "line",
        smooth: s.smooth ?? false,
        showSymbol: false,
        areaStyle: s.area ? { opacity: 0.14 } : undefined,
        itemStyle: s.color ? { color: s.color } : undefined,
        lineStyle: { width: 2, ...(s.color ? { color: s.color } : {}) },
        data: s.data || [],
      })),
    },
    true
  );
}

export function setBarOption(chart, labels, values, yUnit = "", color = "#38bdf8") {
  if (!chart) return;
  chart.setOption(
    {
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "axis",
        backgroundColor: "#0e1420",
        borderColor: "#2b3b57",
        textStyle: { color: "#e5edf8", fontSize: 12 },
      },
      grid: { left: 48, right: 16, top: 18, bottom: 26 },
      xAxis: { type: "category", data: labels, ...DARK_AXIS },
      yAxis: {
        type: "value",
        name: yUnit,
        nameTextStyle: { color: "#8b9bb4", fontSize: 11 },
        ...DARK_AXIS,
      },
      series: [
        {
          type: "bar",
          data: values,
          itemStyle: { color, borderRadius: [3, 3, 0, 0] },
        },
      ],
    },
    true
  );
}

export function setCategoryPieOption(chart, categories) {
  if (!chart) return;
  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        backgroundColor: "#0e1420",
        borderColor: "#2b3b57",
        textStyle: { color: "#e5edf8", fontSize: 12 },
        formatter: "{b}: {c} ms ({d}%)",
      },
      legend: {
        orient: "vertical",
        right: 6,
        top: "middle",
        textStyle: { color: "#cbd5e1", fontSize: 11 },
      },
      series: [
        {
          type: "pie",
          radius: ["45%", "74%"],
          center: ["34%", "50%"],
          label: { show: false },
          data: categories.map((c) => ({ name: c.category, value: c.total_ms })),
        },
      ],
    },
    true
  );
}

export function fmtGiB(bytes) {
  if (bytes == null) return "n/a";
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
