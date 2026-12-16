// 动作语义表：编排展示 code() 与真实执行 run() 同源，扫描登录也复用这里
function selectorExpr(s) {
  if (s.locator && s.locator.selector) return JSON.stringify(s.locator.selector);
  const attr = s.attr || 'data-test';
  return JSON.stringify(`[${attr}="${s.target}"]`);
}

const ACTIONS = {
  click: {
    label: '点击',
    code: s => `await page.locator(${selectorExpr(s)}).click()`,
    run: async (page, loc, s) => {
      await loc.click({ timeout: 6000 });
      return `click(${s.target}) 已点击`;
    },
  },
  fill: {
    label: '输入',
    code: s => `await page.locator(${selectorExpr(s)}).fill(${JSON.stringify(s.value || '')})`,
    run: async (page, loc, s) => {
      await loc.fill(s.value || '');
      return `fill(${s.target}, "${s.value || ''}") 已输入`;
    },
  },
  select: {
    label: '选择',
    code: s => `await page.locator(${selectorExpr(s)}).selectOption(${JSON.stringify(s.value || '')})`,
    run: async (page, loc, s) => {
      await loc.selectOption(s.value);
      await page.waitForTimeout(180);
      return `selectOption(${s.target}, "${s.value || ''}") 已选择`;
    },
  },
  assert: {
    label: '断言',
    code: s => `await expect(page.locator(${selectorExpr(s)})).toContainText(${JSON.stringify(s.value || '')})`,
    run: async (page, loc, s) => {
      const text = (await loc.textContent() || '').trim();
      if (s.value && !text.includes(s.value)) {
        throw new Error(`断言失败：期望包含"${s.value}"，实际"${text}"`);
      }
      return `assert(${s.target}) 实际文本="${text}" ✓`;
    },
  },
};

module.exports = { ACTIONS, selectorExpr };
