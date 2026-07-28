import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import taskRoutes from './routes/tasks';
import categoryRoutes from './routes/categories';
import { getDatabase, closeDatabase } from './database';

dotenv.config();

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);

// Middleware
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// Initialize database on startup
getDatabase();

// Routes
app.use('/api/tasks', taskRoutes);
app.use('/api/categories', categoryRoutes);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Check for overdue tasks (helper endpoint)
app.get('/api/tasks/overdue/check', (_req, res) => {
  const db = getDatabase();
  const today = new Date().toISOString().split('T')[0];
  const overdue = db.prepare(`
    SELECT * FROM tasks
    WHERE due_date IS NOT NULL
      AND due_date < ?
      AND status != 'done'
    ORDER BY due_date ASC
  `).all(today);
  res.json(overdue);
});

// Graceful shutdown
process.on('SIGINT', () => {
  closeDatabase();
  process.exit(0);
});

app.listen(PORT, () => {
  console.log(`🚀 TodoList API server running at http://localhost:${PORT}`);
});

export default app;
