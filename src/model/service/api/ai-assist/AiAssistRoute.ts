import { Request } from 'express';
import IAuthModel from '../../../auth/IAuthModel';
import { SESSION_COOKIE_NAME } from '../../../auth/SessionCookie';
import { readCookie } from '../../../auth/SessionToken';
import { SessionPayload } from '../../../auth/SessionToken';
import container from '../../../ModelContainer';
import IConfiguration from '../../../IConfiguration';
import { isAiAssistNonAdminAllowed } from '../../../aiAssist/AiAssistUtil';

export interface AiAssistAuthorizationError {
    code: 401 | 403;
    message: 'Unauthorized' | 'Forbidden';
}

export const authorizeAiAssistRequest = async (req: Request): Promise<AiAssistAuthorizationError | null> => {
    const auth = container.get<IAuthModel>('IAuthModel');
    if (auth.isEnabled() === false) return null;
    const token = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    let payload: SessionPayload | null;
    try {
        payload = await auth.verify(token);
    } catch {
        return { code: 401, message: 'Unauthorized' };
    }
    if (payload === null) return { code: 401, message: 'Unauthorized' };
    const config = container.get<IConfiguration>('IConfiguration').getConfig();
    if (!isAiAssistNonAdminAllowed(config, process.env) && payload.role !== 'admin') {
        return { code: 403, message: 'Forbidden' };
    }
    return null;
};

export const aiAssistErrorCode = (error: unknown): string => {
    if (typeof error === 'string') return error;
    if (error instanceof Error && /^[A-Za-z][A-Za-z0-9:]+$/u.test(error.message)) return error.message;
    return 'AiAssistRequestFailed';
};

export const aiAssistErrorStatus = (message: string): number => {
    if (message === 'AiAssistFeatureDisabled') return 403;
    if (
        message === 'AiAssistProgramNotFound' ||
        message === 'AiAssistRecordedNotFound' ||
        message === 'AiAssistCaptionIndexNotFound'
    )
        return 404;
    if (message === 'AiAssistPreviewChanged') return 409;
    if (message === 'AiAssistDailyLimitReached') return 429;
    if (message.startsWith('AiAssistProvider') || message === 'AiAssistInvalidResponse') return 502;
    if (message === 'AiAssistUsageUpdateConflict') return 503;
    return 400;
};
