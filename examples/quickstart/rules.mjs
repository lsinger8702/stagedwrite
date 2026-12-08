import { selector } from '../stripe/schema.mjs';

// Example business rules for the quickstart catalog. They only describe problems
// and optional repairs; the caller (user or model) chooses which edit to apply.
const at = (ref, field) => `/nodes/${ref}/fields/${field}`;
export const money = (amount, currency) => `${(amount / 100).toFixed(2)} ${String(currency).toUpperCase()}`;

function plans(draft) {
  const nodes = draft.graph.nodes, edges = Object.values(draft.graph.edges);
  return Object.values(nodes).filter(node => node.nodeType === 'product').map(product => {
    const prices = edges.filter(edge => edge.from === product.id && edge.relationType === 'pricedBy').map(edge => nodes[edge.to]);
    const one = interval => { const found = prices.filter(price => price.fields.interval === interval); return found.length === 1 ? found[0] : undefined; };
    return { product, monthly: one('month'), annual: one('year') };
  });
}

export const rules = [
  { ...selector, id: 'quickstart.same-currency', version: '1', check(draft) {
    const issues = [];
    for (const { product, monthly, annual } of plans(draft)) {
      const base = monthly?.fields.currency, other = annual?.fields.currency;
      if (typeof base !== 'string' || typeof other !== 'string' || base === other) continue;
      issues.push({
        code: 'catalog.currency_mismatch', path: at(annual.id, 'currency'), related: [at(monthly.id, 'currency')],
        message: `商品“${product.fields.name}”的月付用 ${base.toUpperCase()}，年付却是 ${other.toUpperCase()}。同一套餐的价格应使用同一币种。`,
        hint: '按用户实际收款币种选择；如果确实要用另一币种，应另建一个商品，而不是混在同一套餐里。',
        candidates: [{ value: base, label: base.toUpperCase(), message: '与月付保持一致',
          repairOps: { patches: [{ op: 'set', ref: annual.id, scope: 'canonical', path: '/currency', value: base }] } }],
      });
    }
    return issues;
  } },
  { ...selector, id: 'quickstart.annual-discount', version: '1', check(draft) {
    const issues = [];
    for (const { product, monthly, annual } of plans(draft)) {
      const month = monthly?.fields.amount, year = annual?.fields.amount;
      if (typeof month !== 'number' || typeof year !== 'number' || year <= month * 10) continue;
      issues.push({
        code: 'catalog.annual_discount_missing', path: at(annual.id, 'amount'), related: [at(monthly.id, 'amount')],
        message: `商品“${product.fields.name}”年付 ${money(year, annual.fields.currency)}，高于 10 个月月付 ${money(month * 10, monthly.fields.currency)}。本店规则：年付最多收 10 个月的钱（相当于送两个月）。`,
        hint: '可以降低年付价格；除非用户明确要求，不要为了满足规则去改月付。',
        metadata: { monthlyAmount: month, annualAmount: year, maxAnnualAmount: month * 10 },
        repairs: [{ id: 'two-months-free', message: `年付改为 10 个月价格 ${money(month * 10, monthly.fields.currency)}`,
          ops: { patches: [{ op: 'set', ref: annual.id, scope: 'canonical', path: '/amount', value: month * 10 }] } }],
      });
    }
    return issues;
  } },
];
