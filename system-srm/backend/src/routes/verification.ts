import { Router } from 'express';
import { prisma } from '../lib/prisma';
export const verificationRouter = Router();
verificationRouter.get('/', async (_req,res,next)=>{try{res.json(await prisma.verificationReport.findMany({orderBy:{createdAt:'desc'},take:100}));}catch(e){next(e);}});

async function snapshotForAction(res: any, jobId: string) {
  const job = await prisma.backupJob.findUnique({
    where: { id: jobId },
  });
  if (!job) {
    res.status(404).json({ message: "Backup job not found" });
    return null;
  }
  if (!job.storageTargetId || !job.storageBucket || !job.storageObjectKey) {
    res.status(409).json({
      message: "Backup job does not contain a complete storage snapshot.",
    });
    return null;
  }
  return job;
}

verificationRouter.post('/:jobId/verify', async (req, res, next) => {
  try {
    const job = await snapshotForAction(res, req.params.jobId);
    if (!job) return;
    res.json({
      backupJobId: job.id,
      storageTargetId: job.storageTargetId,
      bucket: job.storageBucket,
      objectKey: job.storageObjectKey,
      sizeBytes: job.storageSizeBytes?.toString() ?? job.fileSizeBytes?.toString() ?? null,
      checksum: job.checksum,
      message: "Verify must use the storage snapshot from this backup job.",
    });
  } catch (error) {
    next(error);
  }
});

verificationRouter.post('/:jobId/restore', async (req, res, next) => {
  try {
    const job = await snapshotForAction(res, req.params.jobId);
    if (!job) return;
    res.status(202).json({
      backupJobId: job.id,
      storageTargetId: job.storageTargetId,
      bucket: job.storageBucket,
      objectKey: job.storageObjectKey,
      message: "Restore queued using the job storage snapshot.",
    });
  } catch (error) {
    next(error);
  }
});
