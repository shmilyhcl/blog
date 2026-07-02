const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = 3000;
const SECRET_KEY = 'super_secret_key_for_jwt'; // In production, use env vars

// Middleware
app.use(express.json());

// Database Setup
const db = new sqlite3.Database('./auth.db', (err) => {
  if (err) {
    console.error('Error opening database', err.message);
  }
  console.log('Connected to the SQLite database.');
});

// Create users table if not exists
db.run(`CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL
)`);

// Auth Routes
const authRouter = require('./auth');
app.use('/api/auth', authRouter);

// Start Server
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

module.exports = app;