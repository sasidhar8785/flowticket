# FlowTicket Python Integration Tutorial

Complete guide for integrating FlowTicket API with Python applications.

## Table of Contents

- [Installation](#installation)
- [Client Implementation](#client-implementation)
- [Usage Examples](#usage-examples)
- [Async Support](#async-support)
- [Error Handling](#error-handling)
- [Advanced Patterns](#advanced-patterns)

---

## Installation

```bash
pip install requests
# For async support:
pip install aiohttp
```

---

## Client Implementation

### Basic Client

```python
# flowticket_client.py
import requests
from typing import Dict, List, Optional, Any
from datetime import datetime, timedelta
import time
import json

class FlowTicketClient:
    def __init__(
        self,
        tenant_id: str,
        email: str,
        password: str,
        base_url: str = 'https://api.flowticket.com'
    ):
        self.base_url = base_url
        self.tenant_id = tenant_id
        self.email = email
        self.password = password
        
        self.access_token: Optional[str] = None
        self.refresh_token: Optional[str] = None
        self.token_expires_at: Optional[datetime] = None
        
        self.session = requests.Session()
        self.session.headers.update({
            'x-tenant-id': tenant_id,
            'Content-Type': 'application/json'
        })
    
    def _is_token_expired(self) -> bool:
        """Check if access token is expired or about to expire"""
        if not self.token_expires_at:
            return True
        # Refresh 5 minutes before expiry
        return datetime.now() >= self.token_expires_at - timedelta(minutes=5)
    
    def _request(
        self,
        method: str,
        endpoint: str,
        data: Optional[Dict] = None,
        params: Optional[Dict] = None,
        retry_count: int = 0
    ) -> Dict[str, Any]:
        """Make HTTP request with automatic token refresh and retry logic"""
        
        # Skip auth for login endpoint
        if endpoint != '/api/auth/login':
            # Refresh token if expired
            if self._is_token_expired():
                self._refresh_access_token()
            
            # Add auth header
            self.session.headers['Authorization'] = f'Bearer {self.access_token}'
        
        url = f'{self.base_url}{endpoint}'
        
        try:
            response = self.session.request(
                method=method,
                url=url,
                json=data,
                params=params
            )
            
            # Handle 401 (token expired)
            if response.status_code == 401 and retry_count < 1:
                self._refresh_access_token()
                return self._request(method, endpoint, data, params, retry_count + 1)
            
            # Handle 429 (rate limit)
            if response.status_code == 429 and retry_count < 3:
                retry_after = int(response.headers.get('Retry-After', 60))
                print(f'Rate limit hit. Retrying after {retry_after} seconds...')
                time.sleep(retry_after)
                return self._request(method, endpoint, data, params, retry_count + 1)
            
            # Raise for other errors
            response.raise_for_status()
            
            # Return JSON response
            return response.json() if response.content else {}
            
        except requests.exceptions.HTTPError as e:
            error_data = {}
            try:
                error_data = e.response.json()
            except:
                pass
            
            raise FlowTicketError(
                message=error_data.get('message', str(e)),
                status_code=e.response.status_code,
                details=error_data.get('details', {})
            )
    
    def login(self) -> Dict[str, Any]:
        """Authenticate and obtain access token"""
        response = self._request('POST', '/api/auth/login', data={
            'email': self.email,
            'password': self.password
        })
        
        self.access_token = response['token']
        self.refresh_token = response['refreshToken']
        self.token_expires_at = datetime.now() + timedelta(seconds=response['expiresIn'])
        
        return response
    
    def _refresh_access_token(self):
        """Refresh access token using refresh token"""
        if not self.refresh_token:
            # No refresh token, re-login
            self.login()
            return
        
        try:
            response = self._request('POST', '/api/auth/refresh', data={
                'refreshToken': self.refresh_token
            })
            
            self.access_token = response['token']
            self.refresh_token = response['refreshToken']
            self.token_expires_at = datetime.now() + timedelta(seconds=response['expiresIn'])
            
        except FlowTicketError:
            # Refresh failed, re-login
            self.login()
    
    def logout(self):
        """Logout and invalidate tokens"""
        self._request('POST', '/api/auth/logout')
        self.access_token = None
        self.refresh_token = None
        self.token_expires_at = None
    
    # Ticket methods
    def create_ticket(self, ticket_data: Dict[str, Any]) -> Dict[str, Any]:
        """Create a new ticket"""
        return self._request('POST', '/api/tickets', data=ticket_data)
    
    def get_tickets(self, filters: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """List tickets with optional filters"""
        return self._request('GET', '/api/tickets', params=filters or {})
    
    def get_ticket(self, ticket_id: int) -> Dict[str, Any]:
        """Get a single ticket by ID"""
        return self._request('GET', f'/api/tickets/{ticket_id}')
    
    def update_ticket(self, ticket_id: int, updates: Dict[str, Any]) -> Dict[str, Any]:
        """Update a ticket"""
        return self._request('PATCH', f'/api/tickets/{ticket_id}', data=updates)
    
    def delete_ticket(self, ticket_id: int):
        """Delete a ticket"""
        self._request('DELETE', f'/api/tickets/{ticket_id}')
    
    def add_comment(
        self,
        ticket_id: int,
        content: str,
        internal: bool = False
    ) -> Dict[str, Any]:
        """Add a comment to a ticket"""
        return self._request('POST', f'/api/tickets/{ticket_id}/comments', data={
            'content': content,
            'internal': internal
        })
    
    # Knowledge Base methods
    def search_articles(
        self,
        query: str,
        category: Optional[str] = None,
        limit: int = 10
    ) -> Dict[str, Any]:
        """Search knowledge base articles"""
        params = {'q': query, 'limit': limit}
        if category:
            params['category'] = category
        
        return self._request('GET', '/api/knowledge-base/search', params=params)
    
    def get_article(self, article_id: int) -> Dict[str, Any]:
        """Get a knowledge base article"""
        return self._request('GET', f'/api/knowledge-base/articles/{article_id}')
    
    def semantic_search(
        self,
        query: str,
        limit: int = 5,
        min_score: float = 0.7
    ) -> Dict[str, Any]:
        """Perform semantic search (AI-powered)"""
        return self._request('GET', '/api/knowledge-base/semantic-search', params={
            'q': query,
            'limit': limit,
            'minScore': min_score
        })
    
    # AI Assistant methods
    def chat(self, message: str, context: Optional[List[Dict]] = None) -> Dict[str, Any]:
        """Chat with AI assistant"""
        return self._request('POST', '/api/ai/chat', data={
            'message': message,
            'context': context or []
        })
    
    def classify_ticket(self, title: str, description: str) -> Dict[str, Any]:
        """Classify ticket using AI"""
        return self._request('POST', '/api/ai/classify-ticket', data={
            'title': title,
            'description': description
        })
    
    # Analytics methods
    def get_overview(self, range: str = '7d') -> Dict[str, Any]:
        """Get analytics overview"""
        return self._request('GET', '/api/analytics/overview', params={'range': range})
    
    def get_ticket_analytics(self, filters: Optional[Dict] = None) -> Dict[str, Any]:
        """Get ticket analytics"""
        return self._request('GET', '/api/analytics/tickets', params=filters or {})


class FlowTicketError(Exception):
    """Custom exception for FlowTicket API errors"""
    
    def __init__(self, message: str, status_code: int, details: Dict = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.details = details or {}
    
    def is_auth_error(self) -> bool:
        return self.status_code in (401, 403)
    
    def is_validation_error(self) -> bool:
        return self.status_code == 422
    
    def is_rate_limit_error(self) -> bool:
        return self.status_code == 429
    
    def is_server_error(self) -> bool:
        return self.status_code >= 500
```

---

## Usage Examples

### Basic Usage

```python
from flowticket_client import FlowTicketClient

# Initialize client
client = FlowTicketClient(
    tenant_id='your-tenant-id',
    email='user@example.com',
    password='your-password',
    base_url='https://api.flowticket.com'
)

# Login
client.login()
print('✅ Logged in successfully')

# Create a ticket
ticket = client.create_ticket({
    'title': 'Login page not responding',
    'description': 'Users are reporting that the login page is not loading. Getting timeout errors.',
    'priority': 'high',
    'category': 'technical-issue',
    'tags': ['login', 'timeout', 'critical']
})
print(f'✅ Created ticket #{ticket["id"]}')

# Add a comment
comment = client.add_comment(
    ticket['id'],
    'I\'ve checked the server logs and found the issue. Working on a fix.',
    internal=False
)
print(f'✅ Added comment #{comment["id"]}')

# Update ticket
client.update_ticket(ticket['id'], {
    'status': 'in-progress',
    'priority': 'urgent'
})
print('✅ Updated ticket')

# Search knowledge base
articles = client.search_articles('login timeout', limit=5)
print(f'✅ Found {len(articles["articles"])} relevant articles')

# Use AI classification
classification = client.classify_ticket(
    'Password reset not working',
    'I tried to reset my password but the email never arrives'
)
print(f'✅ AI classification: {classification["category"]} ({classification["priority"]})')

# Get analytics
overview = client.get_overview('30d')
print(f'✅ Total tickets (30d): {overview["totalTickets"]}')
print(f'   SLA compliance: {overview["slaCompliance"]}%')

# Logout
client.logout()
print('✅ Logged out')
```

### Bulk Operations

```python
def bulk_create_tickets(client: FlowTicketClient, tickets_data: List[Dict]) -> Dict:
    """Create multiple tickets with error handling"""
    results = []
    errors = []
    
    for i, ticket_data in enumerate(tickets_data, 1):
        try:
            ticket = client.create_ticket(ticket_data)
            results.append(ticket)
            print(f'✅ Created ticket {i}/{len(tickets_data)}: #{ticket["id"]}')
            
            # Rate limit buffer
            if i % 10 == 0:
                time.sleep(1)
                
        except FlowTicketError as e:
            errors.append({'ticket': ticket_data, 'error': str(e)})
            print(f'❌ Failed to create ticket {i}/{len(tickets_data)}: {e.message}')
    
    return {'results': results, 'errors': errors}

# Usage
tickets_to_create = [
    {'title': f'Ticket {i}', 'description': f'Description {i}', 'priority': 'medium'}
    for i in range(1, 101)
]

result = bulk_create_tickets(client, tickets_to_create)
print(f'\n✅ Successfully created {len(result["results"])} tickets')
print(f'❌ Failed to create {len(result["errors"])} tickets')
```

### Pagination

```python
def fetch_all_tickets(
    client: FlowTicketClient,
    filters: Optional[Dict] = None
) -> List[Dict]:
    """Fetch all tickets matching filters (handles pagination)"""
    all_tickets = []
    page = 1
    
    while True:
        params = {**(filters or {}), 'page': page, 'limit': 100}
        response = client.get_tickets(params)
        
        tickets = response.get('tickets', [])
        all_tickets.extend(tickets)
        
        pagination = response.get('pagination', {})
        print(f'Fetched page {page}/{pagination.get("totalPages", "?")} '
              f'({len(all_tickets)}/{pagination.get("total", "?")} tickets)')
        
        if page >= pagination.get('totalPages', 0):
            break
        
        page += 1
    
    return all_tickets

# Usage
all_open_tickets = fetch_all_tickets(client, {'status': 'open'})
print(f'\n✅ Fetched {len(all_open_tickets)} open tickets')
```

---

## Async Support

### Async Client

```python
# async_flowticket_client.py
import aiohttp
import asyncio
from typing import Dict, List, Optional, Any
from datetime import datetime, timedelta

class AsyncFlowTicketClient:
    def __init__(
        self,
        tenant_id: str,
        email: str,
        password: str,
        base_url: str = 'https://api.flowticket.com'
    ):
        self.base_url = base_url
        self.tenant_id = tenant_id
        self.email = email
        self.password = password
        
        self.access_token: Optional[str] = None
        self.refresh_token: Optional[str] = None
        self.token_expires_at: Optional[datetime] = None
        
        self.session: Optional[aiohttp.ClientSession] = None
    
    async def __aenter__(self):
        self.session = aiohttp.ClientSession(headers={
            'x-tenant-id': self.tenant_id,
            'Content-Type': 'application/json'
        })
        await self.login()
        return self
    
    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if self.session:
            await self.session.close()
    
    def _is_token_expired(self) -> bool:
        if not self.token_expires_at:
            return True
        return datetime.now() >= self.token_expires_at - timedelta(minutes=5)
    
    async def _request(
        self,
        method: str,
        endpoint: str,
        data: Optional[Dict] = None,
        params: Optional[Dict] = None,
        retry_count: int = 0
    ) -> Dict[str, Any]:
        """Make async HTTP request"""
        
        if endpoint != '/api/auth/login':
            if self._is_token_expired():
                await self._refresh_access_token()
            
            headers = {'Authorization': f'Bearer {self.access_token}'}
        else:
            headers = {}
        
        url = f'{self.base_url}{endpoint}'
        
        async with self.session.request(
            method=method,
            url=url,
            json=data,
            params=params,
            headers=headers
        ) as response:
            
            # Handle 401 (token expired)
            if response.status == 401 and retry_count < 1:
                await self._refresh_access_token()
                return await self._request(method, endpoint, data, params, retry_count + 1)
            
            # Handle 429 (rate limit)
            if response.status == 429 and retry_count < 3:
                retry_after = int(response.headers.get('Retry-After', 60))
                print(f'Rate limit hit. Retrying after {retry_after} seconds...')
                await asyncio.sleep(retry_after)
                return await self._request(method, endpoint, data, params, retry_count + 1)
            
            # Check for errors
            if response.status >= 400:
                error_data = await response.json() if response.content_length else {}
                raise FlowTicketError(
                    message=error_data.get('message', f'HTTP {response.status}'),
                    status_code=response.status,
                    details=error_data.get('details', {})
                )
            
            return await response.json() if response.content_length else {}
    
    async def login(self) -> Dict[str, Any]:
        """Authenticate and obtain access token"""
        response = await self._request('POST', '/api/auth/login', data={
            'email': self.email,
            'password': self.password
        })
        
        self.access_token = response['token']
        self.refresh_token = response['refreshToken']
        self.token_expires_at = datetime.now() + timedelta(seconds=response['expiresIn'])
        
        return response
    
    async def _refresh_access_token(self):
        """Refresh access token"""
        if not self.refresh_token:
            await self.login()
            return
        
        try:
            response = await self._request('POST', '/api/auth/refresh', data={
                'refreshToken': self.refresh_token
            })
            
            self.access_token = response['token']
            self.refresh_token = response['refreshToken']
            self.token_expires_at = datetime.now() + timedelta(seconds=response['expiresIn'])
            
        except FlowTicketError:
            await self.login()
    
    async def create_ticket(self, ticket_data: Dict[str, Any]) -> Dict[str, Any]:
        """Create a new ticket"""
        return await self._request('POST', '/api/tickets', data=ticket_data)
    
    async def get_tickets(self, filters: Optional[Dict] = None) -> Dict[str, Any]:
        """List tickets"""
        return await self._request('GET', '/api/tickets', params=filters or {})
    
    async def get_ticket(self, ticket_id: int) -> Dict[str, Any]:
        """Get a single ticket"""
        return await self._request('GET', f'/api/tickets/{ticket_id}')
    
    async def update_ticket(self, ticket_id: int, updates: Dict) -> Dict[str, Any]:
        """Update a ticket"""
        return await self._request('PATCH', f'/api/tickets/{ticket_id}', data=updates)
```

### Async Usage

```python
import asyncio

async def main():
    async with AsyncFlowTicketClient(
        tenant_id='your-tenant-id',
        email='user@example.com',
        password='your-password'
    ) as client:
        
        # Create multiple tickets concurrently
        tickets_data = [
            {'title': f'Ticket {i}', 'description': f'Desc {i}', 'priority': 'medium'}
            for i in range(1, 11)
        ]
        
        # Create tickets concurrently (respecting rate limits)
        tasks = [client.create_ticket(data) for data in tickets_data]
        tickets = await asyncio.gather(*tasks, return_exceptions=True)
        
        # Count successes and failures
        successes = [t for t in tickets if not isinstance(t, Exception)]
        failures = [t for t in tickets if isinstance(t, Exception)]
        
        print(f'✅ Created {len(successes)} tickets')
        print(f'❌ Failed {len(failures)} tickets')

# Run
asyncio.run(main())
```

---

## Error Handling

### Comprehensive Error Handler

```python
from flowticket_client import FlowTicketClient, FlowTicketError

def handle_flowticket_error(error: FlowTicketError):
    """Handle FlowTicket API errors"""
    
    if error.is_validation_error():
        print('❌ Validation failed:')
        for detail in error.details.get('details', []):
            print(f'  - {detail.get("field")}: {detail.get("message")}')
    
    elif error.is_rate_limit_error():
        retry_after = error.details.get('retryAfter', 60)
        print(f'❌ Rate limit exceeded. Retry after {retry_after} seconds.')
    
    elif error.is_auth_error():
        print('❌ Authentication failed. Please check your credentials.')
    
    elif error.is_server_error():
        print('❌ Server error. Please try again later.')
    
    else:
        print(f'❌ Error: {error.message} (Status: {error.status_code})')

# Usage
try:
    ticket = client.create_ticket({
        'title': '',  # Invalid: empty title
        'description': 'Test'
    })
except FlowTicketError as e:
    handle_flowticket_error(e)
```

---

## Advanced Patterns

### Context Manager

```python
class FlowTicketContextManager:
    """Context manager for FlowTicket client"""
    
    def __init__(self, **kwargs):
        self.client = FlowTicketClient(**kwargs)
    
    def __enter__(self):
        self.client.login()
        return self.client
    
    def __exit__(self, exc_type, exc_val, exc_tb):
        try:
            self.client.logout()
        except:
            pass

# Usage
with FlowTicketContextManager(
    tenant_id='your-tenant-id',
    email='user@example.com',
    password='your-password'
) as client:
    ticket = client.create_ticket({
        'title': 'Test ticket',
        'description': 'Test description'
    })
    print(f'Created ticket #{ticket["id"]}')
# Automatically logs out
```

### Retry Decorator

```python
import functools
import time

def retry_on_error(max_retries=3, delay=1, backoff=2):
    """Decorator for retrying failed requests"""
    
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            retries = 0
            current_delay = delay
            
            while retries <= max_retries:
                try:
                    return func(*args, **kwargs)
                except FlowTicketError as e:
                    # Don't retry on client errors (except rate limit)
                    if e.status_code >= 400 and e.status_code < 500 and e.status_code != 429:
                        raise
                    
                    if retries == max_retries:
                        raise
                    
                    retries += 1
                    print(f'Retry {retries}/{max_retries} after {current_delay}s')
                    time.sleep(current_delay)
                    current_delay *= backoff
            
            return None
        
        return wrapper
    return decorator

# Usage
@retry_on_error(max_retries=5, delay=1, backoff=2)
def create_ticket_with_retry(client, ticket_data):
    return client.create_ticket(ticket_data)

ticket = create_ticket_with_retry(client, {
    'title': 'Test ticket',
    'description': 'This will be created with retry logic'
})
```

### Caching

```python
from functools import lru_cache
from datetime import datetime, timedelta

class CachedFlowTicketClient(FlowTicketClient):
    """FlowTicket client with caching"""
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._cache = {}
        self._cache_ttl = timedelta(minutes=5)
    
    def _get_from_cache(self, key: str):
        """Get value from cache if not expired"""
        if key in self._cache:
            value, expires_at = self._cache[key]
            if datetime.now() < expires_at:
                return value
        return None
    
    def _set_in_cache(self, key: str, value: any):
        """Set value in cache with TTL"""
        expires_at = datetime.now() + self._cache_ttl
        self._cache[key] = (value, expires_at)
    
    def get_ticket(self, ticket_id: int, use_cache: bool = True) -> Dict[str, Any]:
        """Get ticket with caching"""
        cache_key = f'ticket:{ticket_id}'
        
        if use_cache:
            cached = self._get_from_cache(cache_key)
            if cached:
                print(f'✅ Cache hit: ticket {ticket_id}')
                return cached
        
        ticket = super().get_ticket(ticket_id)
        self._set_in_cache(cache_key, ticket)
        
        return ticket
    
    def update_ticket(self, ticket_id: int, updates: Dict) -> Dict[str, Any]:
        """Update ticket and invalidate cache"""
        result = super().update_ticket(ticket_id, updates)
        
        # Invalidate cache
        cache_key = f'ticket:{ticket_id}'
        if cache_key in self._cache:
            del self._cache[cache_key]
        
        return result
```

---

**Next Steps:**
- See [Node.js Integration Tutorial](./INTEGRATION_TUTORIALS.md)
- See [Webhook Documentation](./WEBHOOKS.md)
- See [API Developer Guide](./API_DEVELOPER_GUIDE.md)

**Support:**
- API Reference: https://docs.flowticket.com/api
- Python Package: `pip install flowticket` (coming soon)
- GitHub: https://github.com/flowticket/python-sdk
