// ============================================================================
// Transfer routes: bulk transfer + history.
// ============================================================================

import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, operatorOrAdmin } from '../middleware/auth';
import { recordBulkTransfer, recordTransfer, transferHistory, listInventory, availableContainers } from '../services/ledger';
import type { TransferInput, BulkTransferInput, TransferHistoryRow, StockFilters } from '../types/inventory';

const transferLineSchema = z.object({
  inventory_id: z.number().int().positive(),
  qty_pcs: z.number().positive(),
});

const transferSchema = z.object({
  inventory_id: z.number().int().positive(),
  qty_pcs: z.number().positive(),
  to_branch_id: z.number().int().positive(),
  to_storage_location_id: z.number().int().positive(),
  movement_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().nullable().optional(),
});

const bulkTransferSchema = z.object({
  lines: z.array(transferLineSchema).min(1),
  to_branch_id: z.number().int().positive(),
  to_storage_location_id: z.number().int().positive(),
  movement_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().nullable().optional(),
});

export async function transferRoutes(app: FastifyInstance) {
  // POST /api/transfer (single line - legacy)
  app.post('/api/transfer', {
    preHandler: [authenticate, operatorOrAdmin],
    schema: {
      body: {
        type: 'object',
        required: ['inventory_id', 'qty_pcs', 'to_branch_id', 'to_storage_location_id', 'movement_date'],
        properties: {
          inventory_id: { type: 'integer' },
          qty_pcs: { type: 'number', minimum: 1 },
          to_branch_id: { type: 'integer' },
          to_storage_location_id: { type: 'integer' },
          movement_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          notes: { type: ['string', 'null'] },
        },
      },
    },
  }, async (req, reply) => {
    const input = transferSchema.parse(req.body) as TransferInput;
    const authReq = req as any;
    const result = recordTransfer(input, authReq.user.id);
    if (!result.ok) return reply.code(400).send({ ok: false, error: result.error });
    return reply.send({ ok: true, data: result });
  });

  // POST /api/transfer/bulk (multi-line)
  app.post('/api/transfer/bulk', {
    preHandler: [authenticate, operatorOrAdmin],
    schema: {
      body: {
        type: 'object',
        required: ['lines', 'to_branch_id', 'to_storage_location_id', 'movement_date'],
        properties: {
          lines: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['inventory_id', 'qty_pcs'],
              properties: {
                inventory_id: { type: 'integer' },
                qty_pcs: { type: 'number', minimum: 1 },
              },
            },
          },
          to_branch_id: { type: 'integer' },
          to_storage_location_id: { type: 'integer' },
          movement_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          notes: { type: ['string', 'null'] },
        },
      },
    },
  }, async (req, reply) => {
    const input = bulkTransferSchema.parse(req.body) as BulkTransferInput;
    const authReq = req as any;
    const result = recordBulkTransfer(input, authReq.user.id);
    if (!result.ok) return reply.code(400).send({ ok: false, error: result.error });
    return reply.send({ ok: true, data: result });
  });

  // GET /api/transfer/history
  app.get('/api/transfer/history', { preHandler: [authenticate, operatorOrAdmin] }, async (req, reply) => {
    const history = transferHistory(300);
    return reply.send({ ok: true, data: history });
  });

  // GET /api/stock/available-containers?branchId=1&storageId=2
  app.get('/api/stock/available-containers', { preHandler: [authenticate, operatorOrAdmin] }, async (req, reply) => {
    const branchId = Number(req.query.branchId);
    const storageId = req.query.storageId ? Number(req.query.storageId) : null;
    if (!branchId) return reply.code(400).send({ ok: false, error: 'branchId required' });
    const containers = availableContainers(branchId, storageId);
    return reply.send({ ok: true, data: containers });
  });

  // GET /api/stock/container-lines?containerId=1&branchId=1&storageId=2
  app.get('/api/stock/container-lines', { preHandler: [authenticate, operatorOrAdmin] }, async (req, reply) => {
    const containerId = Number(req.query.containerId);
    const branchId = Number(req.query.branchId);
    const storageId = req.query.storageId ? Number(req.query.storageId) : null;
    if (!containerId || !branchId) return reply.code(400).send({ ok: false, error: 'containerId and branchId required' });
    const lines = listInventory({ container_id: containerId, branch_id: branchId, storage_location_id: storageId, include_zero: false });
    return reply.send({ ok: true, data: lines });
  });

  // GET /api/stock/inventory (with filters)
  app.get('/api/stock/inventory', { preHandler: [authenticate, operatorOrAdmin] }, async (req, reply) => {
    const filters: StockFilters = {};
    const q = req.query as any;
    if (q.brand_id) filters.brand_id = Number(q.brand_id);
    if (q.container_id) filters.container_id = Number(q.container_id);
    if (q.branch_id) filters.branch_id = Number(q.branch_id);
    if (q.storage_location_id) filters.storage_location_id = Number(q.storage_location_id);
    if (q.count_code) filters.count_code = q.count_code;
    if (q.channel) filters.channel = q.channel;
    if (q.date_from) filters.date_from = q.date_from;
    if (q.date_to) filters.date_to = q.date_to;
    if (q.search) filters.search = q.search;
    if (q.include_zero) filters.include_zero = q.include_zero === 'true';
    if (q.limit) filters.limit = Number(q.limit);

    const { listInventory } = await import('../services/ledger');
    const inventory = listInventory(filters);
    return reply.send({ ok: true, data: inventory });
  });
}