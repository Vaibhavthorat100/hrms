import prisma from '../../config/prisma.js';
import { parseResumeFromPDF, calculateFitScore } from '../ai/gemini.js';
import fs from 'fs/promises';
import path from 'path';

function resumeUrlToAbsolutePath(resumeUrl) {
  if (!resumeUrl || typeof resumeUrl !== 'string') return null;
  const clean = resumeUrl.replace(/^[\\/]+/, '');
  return path.join(process.cwd(), 'public', clean);
}

export async function processCandidateResumeInBackground(candidateId) {
  if (!candidateId) return;

  try {
    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!candidate) return;

    if (candidate.resumeParseStatus === 'processing' || candidate.resumeParseStatus === 'done') {
      return;
    }

    await prisma.candidate.update({
      where: { id: candidateId },
      data: {
        resumeParseStatus: 'processing',
        resumeParseError: null,
        resumeParseAttempts: (candidate.resumeParseAttempts || 0) + 1
      }
    });

    const resumePath = resumeUrlToAbsolutePath(candidate.resumeUrl);
    if (!resumePath) {
      throw new Error('Missing resumeUrl for candidate');
    }

    const buffer = await fs.readFile(resumePath);
    if (!buffer || buffer.length === 0) {
      throw new Error('Resume file is empty');
    }

    const aiResult = await parseResumeFromPDF(buffer, 'application/pdf');
    if (!aiResult) {
      throw new Error('AI resume parsing returned empty result');
    }

    const resumeText = aiResult.rawText || '';
    delete aiResult.rawText;

    let fitScore = candidate.fitScore ?? 0;
    let fitAnalysis = candidate.fitAnalysis || 'Analysis pending...';
    let fitRecommendation = candidate.fitRecommendation || 'Pending Review';
    let fitStrengths = candidate.fitStrengths || [];
    let fitGaps = candidate.fitGaps || [];

    if (candidate.jobRequisition) {
      const job = await prisma.jobRequisition.findUnique({ where: { id: candidate.jobRequisition } });
      if (job) {
        const candidateProfile = {
          skills: aiResult.skills || [],
          totalExperienceYears: aiResult.totalExperienceYears || 0,
          currentRole: aiResult.currentRole || '',
          education: aiResult.education || [],
          summary: aiResult.summary || '',
          rawText: resumeText
        };

        const jobRequirements = {
          title: job.title || 'N/A',
          department: job.department || 'N/A',
          description: job.description || 'N/A',
          requirements: job.requirements || [],
          skillsRequired: job.skillsRequired || []
        };

        const fitResult = await calculateFitScore(candidateProfile, jobRequirements);
        if (fitResult) {
          fitScore = fitResult.fitScore || 0;
          fitAnalysis = fitResult.analysis || '';
          fitRecommendation = fitResult.recommendation || 'Weak Match';
          fitStrengths = fitResult.strengths || [];
          fitGaps = fitResult.gaps || [];
        }
      }
    }

    await prisma.candidate.update({
      where: { id: candidateId },
      data: {
        parsedResume: aiResult,
        resumeText,
        fitScore,
        fitAnalysis,
        fitRecommendation,
        fitStrengths,
        fitGaps,
        resumeParseStatus: 'done',
        resumeParsedAt: new Date(),
        resumeParseError: null
      }
    });
  } catch (err) {
    try {
      await prisma.candidate.update({
        where: { id: candidateId },
        data: {
          resumeParseStatus: 'failed',
          resumeParseError: err?.message || String(err)
        }
      });
    } catch {
      // best-effort only
    }
  }
}

