/** Input rules of the knowledge base routes (see shared/validate.js). */
import { text, oneOf, uuid, list, int, ValidationError, LIMITS } from '../../shared/validate.js';

// Article / category input rules (shape and length). Article bodies are HTML written in the editor; the gateway already strips
// scripts and event handlers, here only the size is bounded.
export const ARTICLE_STATUSES = ['draft', 'review', 'published', 'archived'];
export const articleSchema = (partial) => ({
  title: text({ max: LIMITS.title, required: !partial }),
  content: text({ min: 1, max: 200000, multiline: true, required: !partial, label: 'Content' }),
  summary: text({ max: LIMITS.summary, multiline: true, required: false, nullable: true, min: 0 }),
  category_id: uuid({ required: false, nullable: true, label: 'Category' }),
  status: oneOf(ARTICLE_STATUSES, { required: false }),
  tags: list(text({ max: 50 }), { required: false, max: 30 }),
});
export const categorySchema = {
  name: text({ max: LIMITS.name, label: 'Category name' }),
  description: text({ max: LIMITS.summary, multiline: true, required: false, nullable: true, min: 0 }),
  parent_id: uuid({ required: false, nullable: true, label: 'Parent category' }),
  icon: text({ max: 50, required: false, nullable: true, min: 0 }),
  color: (value, field) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.trim())) throw new ValidationError('Color must look like #3366cc.', field);
    return value.trim();
  },
  sort_order: int({ min: -10000, max: 10000, required: false, label: 'Sort order' }),
};
