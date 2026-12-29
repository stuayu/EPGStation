import { readCookie } from '../../../auth/SessionToken';
import { SESSION_COOKIE_NAME } from '../../../auth/SessionCookie';
import IAuthModel from '../../../auth/IAuthModel';
import container from '../../../ModelContainer';

export const authorizeHeavyAnalysisBenchmark = async (
    cookie?: string,
): Promise<{ code: 401 | 403; message: string } | null> => {
    const auth = container.get<IAuthModel>('IAuthModel');
    if (auth.isEnabled() === false) return { code: 403, message: 'Forbidden' };
    const user = await auth.verify(readCookie(cookie, SESSION_COOKIE_NAME));
    if (user === null) return { code: 401, message: 'Unauthorized' };
    if (user.role !== 'admin') return { code: 403, message: 'Forbidden' };
    return null;
};
