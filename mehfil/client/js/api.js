/* =========================================================
   MEHFIL — api.js
   Frontend REST API Client with lightweight response caching
   ========================================================= */

const MehfilAPI = (function () {
    "use strict";

    const BASE_URL = "https://mehfil-backend-ing6.onrender.com/api";
    const CACHE_LIMIT = 80;
    const GET_CACHE = new Map();
    const IN_FLIGHT = new Map();

    let userId = localStorage.getItem("mehfil_user_id");
    if (!userId) {
        userId = "user_" + Math.random().toString(36).substring(2, 10);
        localStorage.setItem("mehfil_user_id", userId);
    }

    function cacheTtl(endpoint) {
        if (endpoint.startsWith("/status")) return 5000;
        if (endpoint.startsWith("/radio")) return 3000;
        if (endpoint.startsWith("/moods")) return 10000;
        if (endpoint.startsWith("/songs")) return 30000;
        if (endpoint.startsWith("/favorites")) return 10000;
        if (endpoint.startsWith("/community")) return 0; // Realtime chat must always fetch fresh history.
        if (endpoint.startsWith("/requests")) return 8000;
        return 0;
    }

    function remember(key, value, ttl) {
        if (!ttl) return;
        if (GET_CACHE.size >= CACHE_LIMIT) {
            const oldestKey = GET_CACHE.keys().next().value;
            if (oldestKey) GET_CACHE.delete(oldestKey);
        }
        GET_CACHE.set(key, { value, expiresAt: Date.now() + ttl });
    }

    function clearCache() {
        GET_CACHE.clear();
    }

    const REQUEST_TIMEOUT_MS = 60000;
    const GET_RETRY_DELAY_MS = 1200;

    function isAbortError(error) {
        return error?.name === "AbortError" || error?.code === 20;
    }

    function wait(ms) {
        return new Promise(resolve => window.setTimeout(resolve, ms));
    }

    async function request(endpoint, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        const isGet = method === "GET";
        const cacheKey = isGet ? endpoint : null;
        const ttl = isGet ? cacheTtl(endpoint) : 0;

        if (isGet && ttl) {
            const cached = GET_CACHE.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) return cached.value;
            if (cached) GET_CACHE.delete(cacheKey);
            if (IN_FLIGHT.has(cacheKey)) return IN_FLIGHT.get(cacheKey);
        }

        const headers = {
            "x-user-id": userId,
            ...(options.headers || {})
        };
        if (options.body && !headers["Content-Type"] && !headers["content-type"]) {
            headers["Content-Type"] = "application/json";
        }

        const requestPromise = (async () => {
            const maxAttempts = isGet ? 2 : 1;
            try {
                for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                    const controller = new AbortController();
                    const externalSignal = options.signal;
                    let timedOut = false;
                    let externalAbortHandler = null;
                    const timeoutId = window.setTimeout(() => {
                        timedOut = true;
                        controller.abort();
                    }, REQUEST_TIMEOUT_MS);

                    if (externalSignal) {
                        if (externalSignal.aborted) {
                            controller.abort();
                        } else {
                            externalAbortHandler = () => controller.abort();
                            externalSignal.addEventListener("abort", externalAbortHandler, { once: true });
                        }
                    }

                    try {
                        const fetchOptions = { ...options, method, headers, signal: controller.signal };
                        const resp = await fetch(`${BASE_URL}${endpoint}`, fetchOptions);

                        if (!resp.ok) {
                            const errData = await resp.json().catch(() => ({}));
                            const error = new Error(errData.error || `HTTP ${resp.status}`);
                            error.status = resp.status;
                            error.retryable = isGet && [502, 503, 504].includes(resp.status);
                            throw error;
                        }

                        const data = await resp.json();
                        if (isGet) remember(cacheKey, data, ttl);
                        else clearCache();
                        return data;
                    } catch (error) {
                        if (externalSignal?.aborted) {
                            // A caller deliberately cancelled this request; do not retry or report it as a failure.
                            throw error;
                        }

                        const retryableNetworkError = error instanceof TypeError;
                        const retryableTimeout = timedOut && isGet;
                        const shouldRetry = isGet && attempt < maxAttempts &&
                            (retryableNetworkError || retryableTimeout || error.retryable);

                        if (shouldRetry) {
                            console.warn(`[API] ${endpoint} temporarily unavailable; retrying (${attempt}/${maxAttempts - 1}).`);
                            await wait(GET_RETRY_DELAY_MS);
                            continue;
                        }

                        if (timedOut) {
                            throw new Error(`API request timed out after ${REQUEST_TIMEOUT_MS / 1000}s: ${endpoint}`);
                        }
                        throw error;
                    } finally {
                        window.clearTimeout(timeoutId);
                        if (externalSignal && externalAbortHandler) {
                            externalSignal.removeEventListener("abort", externalAbortHandler);
                        }
                    }
                }
                throw new Error(`API request failed: ${endpoint}`);
            } catch (error) {
                if (isAbortError(error) && options.signal?.aborted) {
                    console.debug(`[API] Request cancelled by caller: ${endpoint}`);
                } else {
                    console.error(`[API Error] ${endpoint}:`, error);
                }
                throw error;
            } finally {
                if (cacheKey) IN_FLIGHT.delete(cacheKey);
            }
        })();

        if (isGet && ttl) IN_FLIGHT.set(cacheKey, requestPromise);
        return requestPromise;
    }

    return {
        getUserId: () => userId,
        clearCache,

        getStatus: () => request("/status"),
        getMoods: () => request("/moods"),

        getSongs: (params = {}) => {
            const searchParams = new URLSearchParams();
            if (params.mood && params.mood !== "all") searchParams.append("mood", params.mood);
            if (params.search) searchParams.append("search", params.search);
            if (params.limit) searchParams.append("limit", params.limit);
            const query = searchParams.toString() ? `?${searchParams.toString()}` : "";
            return request(`/songs${query}`);
        },

        getRandomSong: (mood) => {
            const q = mood && mood !== "all" ? `?mood=${encodeURIComponent(mood)}` : "";
            return request(`/songs/random${q}`);
        },
        getSongById: (id) => request(`/songs/${encodeURIComponent(id)}`),
        recordPlay: (id, mood) => request(`/songs/${encodeURIComponent(id)}/play`, {
            method: "POST",
            body: JSON.stringify({ mood })
        }),
        getRadioState: () => request("/radio"),
        getPersonalRadio: (params = {}) => {
            const searchParams = new URLSearchParams();
            if (params.mood) searchParams.append("mood", params.mood);
            if (params.limit) searchParams.append("limit", params.limit);
            if (Array.isArray(params.recentIds)) {
                const recentIds = params.recentIds
                    .map(Number)
                    .filter(id => Number.isInteger(id) && id > 0)
                    .slice(0, 12);
                if (recentIds.length) searchParams.append("recent", recentIds.join(","));
            }
            const query = searchParams.toString() ? `?${searchParams.toString()}` : "";
            return request(`/radio/personalized${query}`);
        },
        getRequests: () => request("/requests"),
        submitRequest: (data) => request("/requests", { method: "POST", body: JSON.stringify(data) }),
        voteRequest: (id) => request(`/requests/${encodeURIComponent(id)}/vote`, { method: "POST" }),
        getCommunityMessages: () => request("/community"),
        postCommunityMessage: (data) => request("/community", { method: "POST", body: JSON.stringify(data) }),
        editCommunityMessage: (id, data) => request(`/community/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify(data)
        }),
        deleteCommunityMessage: (id) => request(`/community/${encodeURIComponent(id)}`, { method: "DELETE" }),
        likeCommunityMessage: (id) => request(`/community/${encodeURIComponent(id)}/like`, { method: "POST" }),
        getFavorites: () => request("/favorites"),
        toggleFavorite: (songId) => request("/favorites", {
            method: "POST",
            body: JSON.stringify({ songId })
        }),

        getPlaylists: () => request("/playlists"),
        getPlaylist: (playlistId) => request(`/playlists/${encodeURIComponent(playlistId)}`),
        createPlaylist: (name) => request("/playlists", {
            method: "POST",
            body: JSON.stringify({ name })
        }),
        renamePlaylist: (playlistId, name) => request(`/playlists/${encodeURIComponent(playlistId)}`, {
            method: "PATCH",
            body: JSON.stringify({ name })
        }),
        deletePlaylist: (playlistId) => request(`/playlists/${encodeURIComponent(playlistId)}`, {
            method: "DELETE"
        }),
        addSongToPlaylist: (playlistId, songId) => request(`/playlists/${encodeURIComponent(playlistId)}/songs`, {
            method: "POST",
            body: JSON.stringify({ songId })
        }),
        removeSongFromPlaylist: (playlistId, songId) => request(
            `/playlists/${encodeURIComponent(playlistId)}/songs/${encodeURIComponent(songId)}`,
            { method: "DELETE" }
        )
    };
})();

// Expose the API client for modules loaded through the browser global scope.
window.MehfilAPI = MehfilAPI;
