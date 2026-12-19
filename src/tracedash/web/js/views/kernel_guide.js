/**
 * Entry point for Kernel Studio's Guide tab — opens the unified 5-tab Guide Hub
 * directly on the 'Single-Kernel Microarch Optimization' (kernel) section.
 */
import { mountGuideView } from "./guide.js";

export async function mountKernelGuideView(container, ctx = {}) {
  return mountGuideView(container, { ...ctx, defaultGuideTab: "kernel" });
}
