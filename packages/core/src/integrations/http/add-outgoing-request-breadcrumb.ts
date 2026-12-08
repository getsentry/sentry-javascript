import { HTTP_REQUEST_METHOD, URL_FRAGMENT, URL_QUERY } from '@sentry/conventions/attributes';
import { addBreadcrumb } from '../../breadcrumbs';
import { getBreadcrumbLogLevelFromHttpStatusCode } from '../../utils/breadcrumb-log-level';
import { filterCollectedUrlFragment, filterCollectedUrlQuery } from '../../utils/data-collection/filterCollectedUrl';
import { getSanitizedUrlStringFromUrlObject, getUrlFragment, getUrlQuery } from '../../utils/url';
import { getRequestOptions, getRequestUrlObject } from './get-request-url';
import type { HttpClientRequest, HttpIncomingMessage } from './types';

/**
 * Create a breadcrumb for a finished outgoing HTTP request.
 */
export function addOutgoingRequestBreadcrumb(
  request: HttpClientRequest,
  response: HttpIncomingMessage | undefined,
): void {
  const urlObject = getUrlObjectFromClientRequest(request);

  const statusCode = response?.statusCode;
  const level = getBreadcrumbLogLevelFromHttpStatusCode(statusCode);

  addBreadcrumb(
    {
      category: 'http',
      data: {
        status_code: statusCode,
        url: urlObject ? getSanitizedUrlStringFromUrlObject(urlObject) : '',
        // eslint-disable-next-line typescript/no-deprecated
        [HTTP_REQUEST_METHOD]: request.method || 'GET',
        [URL_QUERY]: filterCollectedUrlQuery(getUrlQuery(urlObject?.search)),
        [URL_FRAGMENT]: filterCollectedUrlFragment(getUrlFragment(urlObject?.hash)),
      },
      type: 'http',
      level,
    },
    {
      event: 'response',
      request,
      response,
    },
  );
}

function getUrlObjectFromClientRequest(request: HttpClientRequest): URL | undefined {
  try {
    return getRequestUrlObject(getRequestOptions(request));
  } catch {
    return undefined;
  }
}
