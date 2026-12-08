const jwt = require('jsonwebtoken');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const JWT_SECRET = process.env.JWT_SECRET || 'spar_product_library_secure_jwt_secret_key_2026_xyz';

function readToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
  } catch {
    return null;
  }
}

/** Admin-only routes. Old access-code tokens (role 'guest') that browsers may still hold are rejected. */
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Access denied. No authentication token provided.' });
  }

  const decoded = readToken(req);
  if (!decoded) {
    return res.status(401).json({ error: 'Invalid or expired token. Please log in again.' });
  }
  if (decoded.role === 'guest') {
    return res.status(403).json({ error: 'Admin login required.' });
  }

  req.user = decoded;
  next();
}

module.exports = { authMiddleware, JWT_SECRET };
