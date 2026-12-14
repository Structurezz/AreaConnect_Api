const jwt = require('jsonwebtoken');

// sid: the session (device) the token belongs to. Signing in elsewhere
// replaces the user's session, and tokens with the old sid are refused.
const generateAccessToken = (userId, role, estateId, sid) => {
  return jwt.sign(
    { userId, role, estateId, ...(sid ? { sid } : {}) },
    process.env.JWT_SECRET,
    { expiresIn: process.env.NODE_ENV === 'production' ? '15m' : '7d' }
  );
};

const generateRefreshToken = (userId) => {
  return jwt.sign(
    { userId },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: '30d' }
  );
};

const verifyRefreshToken = (token) => {
  return jwt.verify(token, process.env.JWT_REFRESH_SECRET);
};

module.exports = { generateAccessToken, generateRefreshToken, verifyRefreshToken };
