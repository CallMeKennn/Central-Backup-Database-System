import { Router } from 'express';
import { prisma } from '../lib/prisma';
export const verificationRouter = Router();
verificationRouter.get('/', async (_req,res,next)=>{try{res.json(await prisma.verificationReport.findMany({orderBy:{createdAt:'desc'},take:100}));}catch(e){next(e);}});
