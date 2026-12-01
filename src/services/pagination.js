/**
 * Every paginated answer has the same shape:
 *   { "items": [...], "page": 1, "limit": 20, "total": 57 }
 * `page` and `limit` are validated in middleware/validation.js (page ≥ 1, 1 ≤ limit ≤ 100).
 */
export function paginate(allItems, { page, limit }) {
  const start = (page - 1) * limit;
  return { items: allItems.slice(start, start + limit), page, limit, total: allItems.length };
}
