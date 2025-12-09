import axios, {
	type AxiosInstance,
	type AxiosRequestConfig,
	type AxiosResponse,
} from 'axios';

const API_BASE_URL =
	import.meta.env.PUBLIC_API_BASE_URL ??
	import.meta.env.PUBLIC_API_URL ??
	'/api';

// Shared Axios instance for the app
export const apiClient: AxiosInstance = axios.create({
	baseURL: API_BASE_URL,
	timeout: 15000,
	headers: {
		Accept: 'application/json',
		'Content-Type': 'application/json',
	},
});

apiClient.interceptors.response.use(
	(response) => response,
	(error) => {
		if (error?.response) {
			const { status, data } = error.response;
			const message =
				(data && typeof data === 'object' && 'message' in data
					? (data as { message?: string }).message
					: undefined) ?? 'Request failed';

			const normalizedError = new Error(message);
			return Promise.reject(
				Object.assign(normalizedError, { status, data })
			);
		}

		return Promise.reject(error);
	}
);

export const setAuthToken = (token?: string) => {
	if (token) {
		apiClient.defaults.headers.common.Authorization = `Bearer ${token}`;
		return;
	}

	delete apiClient.defaults.headers.common.Authorization;
};

type RequestConfig = Omit<AxiosRequestConfig, 'url' | 'method'>;

const unwrap = <T>(response: AxiosResponse<T>) => response.data;

export const http = {
	get: async <T>(url: string, config?: RequestConfig): Promise<T> =>
		unwrap(await apiClient.get<T>(url, config)),
	post: async <T, B = unknown>(
		url: string,
		body?: B,
		config?: RequestConfig
	): Promise<T> => unwrap(await apiClient.post<T>(url, body, config)),
	put: async <T, B = unknown>(
		url: string,
		body?: B,
		config?: RequestConfig
	): Promise<T> => unwrap(await apiClient.put<T>(url, body, config)),
	patch: async <T, B = unknown>(
		url: string,
		body?: B,
		config?: RequestConfig
	): Promise<T> => unwrap(await apiClient.patch<T>(url, body, config)),
	delete: async <T>(url: string, config?: RequestConfig): Promise<T> =>
		unwrap(await apiClient.delete<T>(url, config)),
};
