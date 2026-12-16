import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv, Bindings } from './types.js';
import authRoutes from './routes/auth.js';
import superadminRoutes from './routes/superadmin.js';
import employeeRoutes from './routes/employee.js';
import adminRoutes from './routes/admin.js';
import fileRoutes from './routes/files.js';
import payrollIntegrationRoutes from './routes/payroll-integration.js';
import { runScheduledMaintenance } from './cron.js';

const app = new Hono<AppEnv>();

app.use(
  '/api/*',
  cors({
    origin: (origin, c) => {
      if (!origin) return '*';
      const allowed = (c.env.CORS_ORIGIN || '').split(',').map((s: string) => s.trim());
      if (allowed.includes(origin) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return origin;
      }
      return allowed[0] || origin;
    },
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-Device-Id', 'X-Tenant-Id'],
  })
);

app.get('/api/health', (c) => {
  return c.json({ ok: true, service: 'attendance-api', time: new Date().toISOString() });
});

app.route('/api', authRoutes);
app.route('/api/payroll-integration', payrollIntegrationRoutes);
app.route('/api/superadmin', superadminRoutes);
app.route('/api', employeeRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api', fileRoutes);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

app.onError((err, c) => {
  console.error('Unhandled API error:', err);
  return c.json({ error: 'Internal server error' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledMaintenance(env));
  },
};
