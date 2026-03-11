import axios, { AxiosInstance, AxiosResponse } from "axios";
import {
  GreenhouseApplication,
  GreenhouseRejectionReason,
  RejectApplicationBody,
} from "./types";
import { RateLimiter } from "./rate-limiter";

const BASE_URL = "https://harvest.greenhouse.io/v1";

interface ListApplicationsParams {
  created_after?: string;
  created_before?: string;
  candidate_id?: number;
  job_id?: number;
  per_page?: number;
}

export class GreenhouseClient {
  private readonly http: AxiosInstance;
  private readonly rateLimiter: RateLimiter;

  constructor(apiKey: string, onBehalfOfUserId: number) {
    this.rateLimiter = new RateLimiter(10, 10_000);

    this.http = axios.create({
      baseURL: BASE_URL,
      auth: { username: apiKey, password: "" },
      headers: {
        "Content-Type": "application/json",
        "On-Behalf-Of": String(onBehalfOfUserId),
      },
      timeout: 30_000,
    });
  }

  private parseLinkHeader(header: string | undefined): string | null {
    if (!header) return null;
    const match = header.match(/<([^>]+)>;\s*rel="next"/);
    return match ? match[1] : null;
  }

  private async getPage<T>(
    url: string,
    params?: Record<string, string | number | boolean>
  ): Promise<{ data: T[]; nextUrl: string | null }> {
    await this.rateLimiter.acquire();
    let response: AxiosResponse<T[]>;

    try {
      response = await this.http.get<T[]>(url, { params });
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        const retryAfter =
          Number(err.response.headers["retry-after"] ?? 10) * 1000;
        console.warn(`[rate-limit] 429 received, backing off ${retryAfter}ms`);
        await this.rateLimiter.backoff(retryAfter);
        await this.rateLimiter.acquire();
        response = await this.http.get<T[]>(url, { params });
      } else {
        throw err;
      }
    }

    const nextUrl = this.parseLinkHeader(response.headers["link"]);
    return { data: response.data, nextUrl };
  }

  async *listApplicationsPages(
    params: ListApplicationsParams
  ): AsyncGenerator<GreenhouseApplication[]> {
    const initialParams: Record<string, string | number | boolean> = {
      per_page: params.per_page ?? 500,
      ...(params.created_after && { created_after: params.created_after }),
      ...(params.created_before && { created_before: params.created_before }),
      ...(params.candidate_id && { candidate_id: params.candidate_id }),
      ...(params.job_id && { job_id: params.job_id }),
    };

    let url: string | null = "/applications";
    let firstPage = true;

    while (url !== null) {
      const page: { data: GreenhouseApplication[]; nextUrl: string | null } =
        await this.getPage<GreenhouseApplication>(
          url,
          firstPage ? initialParams : undefined
        );
      firstPage = false;
      yield page.data;
      url = page.nextUrl;
    }
  }

  async listAllApplications(
    params: ListApplicationsParams
  ): Promise<GreenhouseApplication[]> {
    const results: GreenhouseApplication[] = [];
    for await (const page of this.listApplicationsPages(params)) {
      results.push(...page);
    }
    return results;
  }

  async rejectApplication(
    applicationId: number,
    body: RejectApplicationBody = {}
  ): Promise<GreenhouseApplication> {
    await this.rateLimiter.acquire();
    try {
      const response = await this.http.post<GreenhouseApplication>(
        `/applications/${applicationId}/reject`,
        body
      );
      return response.data;
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        await this.rateLimiter.backoff();
        await this.rateLimiter.acquire();
        const response = await this.http.post<GreenhouseApplication>(
          `/applications/${applicationId}/reject`,
          body
        );
        return response.data;
      }
      throw err;
    }
  }

  async getRejectionReasons(): Promise<GreenhouseRejectionReason[]> {
    const { data } = await this.getPage<GreenhouseRejectionReason>(
      "/rejection_reasons"
    );
    return data;
  }
}
