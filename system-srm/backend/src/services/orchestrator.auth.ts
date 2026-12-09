import type { RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';

export const requireOrchestratorAuth: RequestHandler = (
  req,
  res,
  next
) => {
  const expectedToken = process.env.ORCHESTRATOR_API_TOKEN;

  // Không cho phép callback nếu chưa cấu hình token
  if (!expectedToken) {
    return res.status(500).json({
      message: 'ORCHESTRATOR_API_TOKEN is not configured',
    });
  }

  const authorization = req.header('authorization') ?? '';
  const prefix = 'Bearer ';

  if (!authorization.startsWith(prefix)) {
    return res.status(401).json({
      message: 'Unauthorized',
    });
  }

  const receivedToken = authorization.slice(prefix.length);

  const expectedBuffer = Buffer.from(expectedToken);
  const receivedBuffer = Buffer.from(receivedToken);

  // So sánh token an toàn, tránh timing attack
  if (
    expectedBuffer.length !== receivedBuffer.length ||
    !timingSafeEqual(expectedBuffer, receivedBuffer)
  ) {
    return res.status(401).json({
      message: 'Unauthorized',
    });
  }

  next();
};