/**
 * Modular 5-Tab TraceDash Guide & Playbook Hub:
 *   1. llm       — Pure LLM (vLLM) Swimlane & Optimization Guide
 *   2. omni      — Multimodal (vLLM-Omni) Multi-Stage Pipeline Guide
 *   3. kernel    — Standalone Single-Kernel Microarch Optimization Case Studies
 *   4. quickstart— Copyable CLI Launch Commands & Keyboard Shortcuts
 *   5. glossary  — Separated Categorized Terminology Glossary & Triage Matrix
 */

import { escapeHtml } from "../charts.js";
import { getLang } from "../i18n.js";
import {
  getKernelGuideData,
  getLlmGuideData,
  getOmniGuideData,
  renderCssTimeline,
} from "./guide_diagrams.js";
import { getGlossaryData, getQuickstartData } from "./guide_glossary.js";

function renderPlaybookTab(data, isZh) {
  const ov = data.overview;
  const walkthroughHtml = (ov.walkthrough || [])
    .map(
      (w) => `
        <div class="kg-walk-item">
          <strong>${escapeHtml(w.title)}</strong>
          <p class="term-desc" style="margin:3px 0 0;">${escapeHtml(w.body)}</p>
        </div>
      `
    )
    .join("");

  const casesHtml = (data.cases || [])
    .map((cs) => {
      const codeHtml =
        cs.codeBefore && cs.codeAfter
          ? `
            <div class="kg-code-diff">
              <div class="kg-code-card kg-code-bad">
                <div class="kg-panel-cap kg-cap-bad">${isZh ? "优化前代码 (Before)" : "Before Code"}</div>
                <pre class="mono">${escapeHtml(cs.codeBefore)}</pre>
              </div>
              <div class="kg-code-card kg-code-good">
                <div class="kg-panel-cap kg-cap-good">${isZh ? "优化后代码 (After)" : "After Code"}</div>
                <pre class="mono">${escapeHtml(cs.codeAfter)}</pre>
              </div>
            </div>
          `
          : "";

      const metricsHtml = (cs.metrics || []).length
        ? `
          <div class="table-wrap kg-metric-tbl">
            <table>
              <thead>
                <tr>
                  <th>${isZh ? "关键指标" : "Metric"}</th>
                  <th class="num">${isZh ? "优化前 (Before)" : "Before"}</th>
                  <th class="num">${isZh ? "优化后 (After)" : "After"}</th>
                  <th class="num">${isZh ? "收益 / 变化" : "Gain / Delta"}</th>
                </tr>
              </thead>
              <tbody>
                ${cs.metrics
                  .map(
                    ([k, b, a, g]) => `
                  <tr>
                    <td><strong>${escapeHtml(k)}</strong></td>
                    <td class="num muted">${escapeHtml(b)}</td>
                    <td class="num" style="color:var(--text);font-weight:600;">${escapeHtml(a)}</td>
                    <td class="num" style="color:var(--green);font-weight:700;">${escapeHtml(g)}</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `
        : "";

      return `
        <div class="card kg-case-card" data-case-id="${escapeHtml(cs.id)}">
          <div class="card-header">
            <div class="row-gap" style="flex-wrap:wrap;">
              <span class="badge badge-green">${escapeHtml(cs.badge)}</span>
              <h3 style="margin:0;">${escapeHtml(cs.title)}</h3>
            </div>
            <div class="kl-lat-toggle">
              <button type="button" class="btn btn-xs btn-primary" data-vg-mode="both">${isZh ? "并排对照" : "Compare"}</button>
              <button type="button" class="btn btn-xs btn-secondary" data-vg-mode="before">${isZh ? "优化前" : "Before"}</button>
              <button type="button" class="btn btn-xs btn-secondary" data-vg-mode="after">${isZh ? "优化后" : "After"}</button>
            </div>
          </div>
          <p class="term-desc" style="margin:0;">${escapeHtml(cs.summary)}</p>
          ${codeHtml}
          <div class="kg-tl-compare" data-vg-compare="both">
            <div class="kg-svg-block" data-vg-panel="before">
              <div class="kg-panel-cap kg-cap-bad">${escapeHtml(cs.beforeTitle)}</div>
              ${renderCssTimeline(cs.beforeDiagram)}
            </div>
            <div class="kg-svg-block" data-vg-panel="after">
              <div class="kg-panel-cap kg-cap-good">${escapeHtml(cs.afterTitle)}</div>
              ${renderCssTimeline(cs.afterDiagram)}
            </div>
          </div>
          <div class="kg-case-footer">
            ${metricsHtml}
            <div class="kg-takeaway">${escapeHtml(cs.takeaway)}</div>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="guide-section">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <h2 class="guide-h2" style="margin:0;">${escapeHtml(data.introTitle)}</h2>
          <p class="term-desc" style="margin:4px 0 0;">${escapeHtml(data.introSub)}</p>
        </div>
        <button class="btn btn-primary btn-sm" data-guide-jump="${escapeHtml(data.actionView)}">${escapeHtml(data.actionLabel)}</button>
      </div>

      <div class="card kg-case-card">
        <div class="card-header">
          <h3 style="margin:0;">${escapeHtml(ov.title)}</h3>
        </div>
        <p class="term-desc" style="margin:0;">${escapeHtml(ov.caption)}</p>
        <div class="kg-overview-split">
          <div class="kg-overview-left">${renderCssTimeline(ov.diagram)}</div>
          <div class="kg-overview-right">${walkthroughHtml}</div>
        </div>
      </div>

      <h2 class="guide-h2">${isZh ? "二、典型优化前后对比实战案例（支持并排对照 / 单看优化前后）" : "2. Concrete Before / After Optimization Case Studies"}</h2>
      <div class="kg-cases-stack">${casesHtml}</div>
    </div>
  `;
}

function renderQuickstartTab(isZh) {
  const q = getQuickstartData(isZh);
  return `
    <div class="guide-section">
      <div>
        <h2 class="guide-h2" style="margin:0;">${escapeHtml(q.title)}</h2>
        <p class="term-desc" style="margin:4px 0 0;">${escapeHtml(q.sub)}</p>
      </div>

      <h3 class="guide-h3">${escapeHtml(q.secCmds)}</h3>
      <div class="steps-grid">
        ${q.cmds
          .map(
            (s) => `
          <div class="card step-card">
            <div class="step-head">
              <span class="step-num mono">${escapeHtml(s.num)}</span>
              <h3>${escapeHtml(s.title)}</h3>
            </div>
            <p class="term-desc">${escapeHtml(s.desc)}</p>
            <div class="code-box">
              <pre class="mono">${escapeHtml(s.code)}</pre>
              <button class="btn btn-secondary btn-xs copy-cmd-btn" data-copy="${escapeHtml(s.code)}">${escapeHtml(q.copyBtn)}</button>
            </div>
          </div>
        `
          )
          .join("")}
      </div>

      <h3 class="guide-h3">${escapeHtml(q.secServingKeys)}</h3>
      <div class="shortcuts-grid">
        ${q.servingKeys
          .map(
            (sc) => `
          <div class="shortcut-card">
            <div class="kbd-group">${sc.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('<span class="muted">+</span>')}</div>
            <span class="shortcut-desc">${escapeHtml(sc.desc)}</span>
          </div>
        `
          )
          .join("")}
      </div>

      <h3 class="guide-h3">${escapeHtml(q.secKernelKeys)}</h3>
      <div class="shortcuts-grid">
        ${q.kernelKeys
          .map(
            (sc) => `
          <div class="shortcut-card">
            <div class="kbd-group">${sc.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('<span class="muted">+</span>')}</div>
            <span class="shortcut-desc">${escapeHtml(sc.desc)}</span>
          </div>
        `
          )
          .join("")}
      </div>
    </div>
  `;
}

function renderGlossaryTab(isZh, activeCat, query) {
  const g = getGlossaryData(isZh);
  const q = (query || "").trim().toLowerCase();
  const catPills = g.categories
    .map(
      (cat) =>
        `<button type="button" class="stage-chip ${cat.id === activeCat ? "active" : ""}" data-gloss-cat="${cat.id}">${escapeHtml(cat.label)}</button>`
    )
    .join("");

  const showTriage = activeCat === "all" || activeCat === "triage";
  const showTerms = activeCat !== "triage";

  const filteredTerms = g.terms.filter((item) => {
    if (activeCat !== "all" && item.cat !== activeCat) return false;
    if (!q) return true;
    return `${item.term} ${item.cn} ${item.formula} ${item.desc}`.toLowerCase().includes(q);
  });

  const filteredTriage = g.triageRows.filter((row) => {
    if (!q) return true;
    return row.join(" ").toLowerCase().includes(q);
  });

  const termCardsHtml = filteredTerms
    .map((item) => {
      const dirBadge =
        item.dir === "high"
          ? `<span class="badge badge-green">${escapeHtml(g.dirHigh)}</span>`
          : item.dir === "low"
            ? `<span class="badge badge-amber">${escapeHtml(g.dirLow)}</span>`
            : `<span class="badge">${escapeHtml(g.dirCtx)}</span>`;
      return `
        <div class="term-card">
          <div class="term-head">
            <div>
              <span class="term-name mono">${escapeHtml(item.term)}</span>
              <span class="term-cn">${escapeHtml(item.cn)}</span>
            </div>
            <div class="row-gap">
              <span class="term-unit mono">${escapeHtml(item.unit)}</span>
              ${dirBadge}
            </div>
          </div>
          <div class="term-formula mono">${escapeHtml(item.formula)}</div>
          <p class="term-desc">${escapeHtml(item.desc)}</p>
        </div>
      `;
    })
    .join("");

  return `
    <div class="guide-section">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <h2 class="guide-h2" style="margin:0;">${escapeHtml(g.title)}</h2>
          <p class="term-desc" style="margin:4px 0 0;">${escapeHtml(g.sub)}</p>
        </div>
        <div class="guide-search-wrap">
          <input id="guide-gloss-search" class="guide-search" type="search" value="${escapeHtml(query || "")}" placeholder="${escapeHtml(g.searchPh)}" />
        </div>
      </div>

      <div class="stage-check-row">${catPills}</div>

      ${
        showTerms
          ? `<div class="terms-grid">${termCardsHtml || `<div class="empty-state">${isZh ? "没有匹配的术语，请换个关键词。" : "No matching terms."}</div>`}</div>`
          : ""
      }

      ${
        showTriage
          ? `
            <h3 class="guide-h3" style="margin-top:6px;">${isZh ? "全栈综合排障决策表（现象 → 根因 → 动作）" : "Full-Stack Bottleneck Triage Matrix"}</h3>
            <div class="card">
              <div class="table-wrap">
                <table>
                  <thead><tr>${g.triageCols.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead>
                  <tbody>
                    ${filteredTriage
                      .map(
                        (r) => `
                      <tr>
                        <td><span class="badge">${escapeHtml(r[0])}</span></td>
                        <td><strong>${escapeHtml(r[1])}</strong></td>
                        <td style="color:var(--text-secondary);">${escapeHtml(r[2])}</td>
                        <td style="color:var(--accent);">${escapeHtml(r[3])}</td>
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>
          `
          : ""
      }
    </div>
  `;
}

export async function mountGuideView(container, ctx = {}) {
  const isZh = getLang() === "zh";
  const defaultTab =
    ctx.defaultGuideTab ||
    (ctx.instance?.engine_type === "vllm_omni" ? "omni" : "llm");

  const guideState = (ctx.drafts ||= {});
  if (!guideState.guideActiveTab || ctx.defaultGuideTab) {
    guideState.guideActiveTab = defaultTab;
  }
  guideState.glossCat ||= "all";
  guideState.glossQuery ||= "";

  const tabs = isZh
    ? [
        { id: "llm", label: "纯文本 LLM 剖析 (vLLM)" },
        { id: "omni", label: "多模态 Omni 剖析 (vLLM-Omni)" },
        { id: "kernel", label: "纯算子微架构实战 (Kernel Studio)" },
        { id: "quickstart", label: "快速上手 & 快捷键" },
        { id: "glossary", label: "专业术语词典 & 排障表" },
      ]
    : [
        { id: "llm", label: "LLM Guide (vLLM)" },
        { id: "omni", label: "Omni Guide (vLLM-Omni)" },
        { id: "kernel", label: "Single-Kernel Optimization" },
        { id: "quickstart", label: "Quickstart & Shortcuts" },
        { id: "glossary", label: "Glossary & Triage" },
      ];

  function render() {
    const active = guideState.guideActiveTab;
    const headerTitle = isZh ? "TraceDash 实战剖析指南与手册" : "TraceDash Analysis Guides & Playbooks";
    const headerSub = isZh
      ? "按「纯文本 LLM / 多模态 Omni / 纯算子微架构 / 快速上手 / 术语词典」五大独立栏目分册编写，全图解对比优化前后效果"
      : "Separated into 5 focused sections: vLLM, vLLM-Omni, Single-Kernel Optimization, Quickstart, and Terminology Glossary";

    let bodyHtml = "";
    if (active === "llm") {
      bodyHtml = renderPlaybookTab(getLlmGuideData(isZh), isZh);
    } else if (active === "omni") {
      bodyHtml = renderPlaybookTab(getOmniGuideData(isZh), isZh);
    } else if (active === "kernel") {
      bodyHtml = renderPlaybookTab(getKernelGuideData(isZh), isZh);
    } else if (active === "quickstart") {
      bodyHtml = renderQuickstartTab(isZh);
    } else {
      bodyHtml = renderGlossaryTab(isZh, guideState.glossCat, guideState.glossQuery);
    }

    container.innerHTML = `
      <div class="view-header">
        <div>
          <h1>${escapeHtml(headerTitle)}</h1>
          <p class="subtitle">${escapeHtml(headerSub)}</p>
        </div>
      </div>

      <div class="guide-subnav" role="tablist">
        ${tabs
          .map(
            (tb) =>
              `<button type="button" class="guide-subtab ${tb.id === active ? "active" : ""}" data-guide-tab="${tb.id}">${escapeHtml(tb.label)}</button>`
          )
          .join("")}
      </div>

      <div id="guide-tab-body">${bodyHtml}</div>
    `;

    // Sub-tab switch
    container.querySelectorAll("[data-guide-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        guideState.guideActiveTab = btn.dataset.guideTab;
        render();
      });
    });

    // Jump to practical view
    container.querySelectorAll("[data-guide-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.guideJump;
        if (ctx.navigate) {
          ctx.navigate(target, target === "kernel_lab" ? { klPage: "inspect" } : {});
        }
      });
    });

    // Interactive Before / After / Compare toggles on every diagram case study
    container.querySelectorAll(".kg-case-card").forEach((card) => {
      const btns = card.querySelectorAll("[data-vg-mode]");
      const compareEl = card.querySelector("[data-vg-compare]");
      const beforePanel = card.querySelector('[data-vg-panel="before"]');
      const afterPanel = card.querySelector('[data-vg-panel="after"]');
      btns.forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.vgMode;
          btns.forEach((b) => {
            const on = b.dataset.vgMode === mode;
            b.classList.toggle("btn-primary", on);
            b.classList.toggle("btn-secondary", !on);
          });
          if (compareEl) compareEl.dataset.vgCompare = mode;
          if (beforePanel) beforePanel.style.display = mode === "after" ? "none" : "flex";
          if (afterPanel) afterPanel.style.display = mode === "before" ? "none" : "flex";
        });
      });
    });

    // Copy buttons in Quickstart
    container.querySelectorAll(".copy-cmd-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const q = getQuickstartData(isZh);
        try {
          await navigator.clipboard.writeText(btn.dataset.copy || "");
          btn.textContent = q.copiedBtn;
          setTimeout(() => {
            btn.textContent = q.copyBtn;
          }, 1500);
        } catch {
          /* ignore */
        }
      });
    });

    // Glossary category filter & search
    container.querySelectorAll("[data-gloss-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        guideState.glossCat = btn.dataset.glossCat;
        render();
      });
    });
    const searchEl = container.querySelector("#guide-gloss-search");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        guideState.glossQuery = searchEl.value;
        const caret = searchEl.selectionStart;
        render();
        const nextInput = container.querySelector("#guide-gloss-search");
        if (nextInput) {
          nextInput.focus();
          if (caret != null) nextInput.setSelectionRange(caret, caret);
        }
      });
    }
  }

  render();
  return { destroy() {} };
}
