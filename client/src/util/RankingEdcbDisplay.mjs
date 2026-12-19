/** Match the same resolved program IDs as the guide. A title is never a reservation key. */
export function enabledEdcbProgramIds(reserves) {
    return reserves.filter(row => row.enabled === true && Number.isSafeInteger(row.programId)).map(row => row.programId);
}

export function rankingReservationDisplay(summary, edcbIds, programIds) {
    const edcb = edcbIds !== null && programIds.some(id => edcbIds.has(id));
    if (summary !== 'unknown' && summary.status === 'unreserved') {
        if (edcb) return { summary: null, edcb };
        if (edcbIds === null) return { summary: 'unknown', edcb };
    }
    return { summary, edcb };
}
