/**
 * Service Impact Analysis Module
 * Provides dependency analysis and impact assessment for the FlowTicket system
 */

import { readFileSync } from 'fs';
import http from 'http';
import net from 'net';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load service dependencies
const serviceDependencies = JSON.parse(
  readFileSync(join(__dirname, '../../shared/service-dependencies.json'), 'utf8')
);

class ImpactAnalyzer {
  constructor() {
    this.services = serviceDependencies.services;
    this.impactGroups = serviceDependencies.impactGroups;
    this.dependencyGraph = this.buildDependencyGraph();
    this.reverseDependencyGraph = this.buildReverseDependencyGraph();
  }

  /**
   * Build forward dependency graph (what does this service depend on?)
   */
  buildDependencyGraph() {
    const graph = new Map();
    for (const [name, service] of Object.entries(this.services)) {
      graph.set(name, service.dependencies || []);
    }
    return graph;
  }

  /**
   * Build reverse dependency graph (what depends on this service?)
   */
  buildReverseDependencyGraph() {
    const reverseGraph = new Map();
    
    // Initialize all services
    for (const name of Object.keys(this.services)) {
      reverseGraph.set(name, []);
    }

    // Build reverse relationships
    for (const [name, service] of Object.entries(this.services)) {
      for (const dep of (service.dependencies || [])) {
        if (reverseGraph.has(dep)) {
          reverseGraph.get(dep).push(name);
        }
      }
    }

    return reverseGraph;
  }

  /**
   * Get all services that would be affected if a service goes down
   * @param {string} serviceName - The service that fails
   * @returns {Object} Impact analysis result
   */
  analyzeDownstreamImpact(serviceName) {
    const affected = new Set();
    const visited = new Set();
    const impactPath = [];

    const dfs = (service, depth, path) => {
      if (visited.has(service)) return;
      visited.add(service);

      const dependents = this.reverseDependencyGraph.get(service) || [];
      for (const dependent of dependents) {
        affected.add(dependent);
        const currentPath = [...path, dependent];
        impactPath.push({
          service: dependent,
          depth: depth + 1,
          path: currentPath.join(' → ')
        });
        dfs(dependent, depth + 1, currentPath);
      }
    };

    dfs(serviceName, 0, [serviceName]);

    return {
      failedService: serviceName,
      failedServiceInfo: this.services[serviceName],
      impactLevel: this.getImpactLevel(serviceName),
      directlyAffected: this.reverseDependencyGraph.get(serviceName) || [],
      totalAffected: Array.from(affected),
      affectedCount: affected.size,
      impactPath: impactPath.sort((a, b) => a.depth - b.depth)
    };
  }

  /**
   * Get all upstream dependencies (what must be up for this service to work?)
   * @param {string} serviceName - The service to check
   * @returns {Object} Upstream dependency analysis
   */
  analyzeUpstreamDependencies(serviceName) {
    const dependencies = new Set();
    const visited = new Set();
    const dependencyPath = [];

    const dfs = (service, depth, path) => {
      if (visited.has(service)) return;
      visited.add(service);

      const deps = this.dependencyGraph.get(service) || [];
      for (const dep of deps) {
        dependencies.add(dep);
        const currentPath = [...path, dep];
        dependencyPath.push({
          service: dep,
          depth: depth + 1,
          path: currentPath.join(' ← '),
          critical: this.impactGroups.critical?.services?.includes(dep) || false
        });
        dfs(dep, depth + 1, currentPath);
      }
    };

    dfs(serviceName, 0, [serviceName]);

    return {
      service: serviceName,
      serviceInfo: this.services[serviceName],
      directDependencies: this.dependencyGraph.get(serviceName) || [],
      allDependencies: Array.from(dependencies),
      dependencyCount: dependencies.size,
      criticalDependencies: Array.from(dependencies).filter(d => 
        this.impactGroups.critical?.services?.includes(d) || false
      ),
      dependencyPath: dependencyPath.sort((a, b) => a.depth - b.depth)
    };
  }

  /**
   * Get the impact level of a service
   */
  getImpactLevel(serviceName) {
    for (const [level, group] of Object.entries(this.impactGroups)) {
      // Handle both formats: array or object with services property
      const services = Array.isArray(group) ? group : group.services;
      if (services && services.includes(serviceName)) {
        return level;
      }
    }
    return 'unknown';
  }

  /**
   * Get a visual dependency tree
   */
  getDependencyTree(serviceName, direction = 'downstream') {
    const tree = { name: serviceName, children: [] };
    const visited = new Set([serviceName]);

    const buildTree = (node, currentService, depth = 0) => {
      if (depth > 5) return; // Prevent infinite loops

      const connections = direction === 'downstream'
        ? this.reverseDependencyGraph.get(currentService) || []
        : this.dependencyGraph.get(currentService) || [];

      for (const conn of connections) {
        if (!visited.has(conn)) {
          visited.add(conn);
          const childNode = {
            name: conn,
            type: this.services[conn]?.type || 'unknown',
            port: this.services[conn]?.port,
            children: []
          };
          node.children.push(childNode);
          buildTree(childNode, conn, depth + 1);
        }
      }
    };

    buildTree(tree, serviceName);
    return tree;
  }

  /**
   * Get service graph data for visualization
   */
  getServiceGraphData() {
    const nodes = [];
    const edges = [];

    // Create nodes
    for (const [name, service] of Object.entries(this.services)) {
      nodes.push({
        id: name,
        label: name,
        title: `${name} (${service.port})`,
        group: service.type,
        port: service.port,
        impactLevel: this.getImpactLevel(name)
      });
    }

    // Create edges
    for (const [name, service] of Object.entries(this.services)) {
      for (const dep of (service.dependencies || [])) {
        edges.push({
          from: name,
          to: dep,
          arrows: 'to'
        });
      }
    }

    return { nodes, edges };
  }

  /**
   * Get health status summary
   */
  async getHealthSummary(healthStatuses) {
    const summary = {
      total: Object.keys(this.services).length,
      healthy: 0,
      unhealthy: 0,
      unknown: 0,
      byType: {},
      byImpactLevel: {
        critical: { total: 0, healthy: 0 },
        high: { total: 0, healthy: 0 },
        medium: { total: 0, healthy: 0 },
        low: { total: 0, healthy: 0 }
      }
    };

    for (const [name, service] of Object.entries(this.services)) {
      const isHealthy = healthStatuses?.[name] ?? null;
      const type = service.type || 'unknown';
      const impactLevel = this.getImpactLevel(name);

      // Count by health
      if (isHealthy === true) summary.healthy++;
      else if (isHealthy === false) summary.unhealthy++;
      else summary.unknown++;

      // Count by type
      if (!summary.byType[type]) {
        summary.byType[type] = { total: 0, healthy: 0 };
      }
      summary.byType[type].total++;
      if (isHealthy) summary.byType[type].healthy++;

      // Count by impact level
      if (summary.byImpactLevel[impactLevel]) {
        summary.byImpactLevel[impactLevel].total++;
        if (isHealthy) summary.byImpactLevel[impactLevel].healthy++;
      }
    }

    return summary;
  }

  /**
   * Generate Mermaid diagram for service dependencies
   */
  generateMermaidDiagram(serviceName = null) {
    let diagram = 'graph TD\n';
    const addedEdges = new Set();

    if (serviceName) {
      // Generate diagram for specific service
      const upstream = this.analyzeUpstreamDependencies(serviceName);
      const downstream = this.analyzeDownstreamImpact(serviceName);

      diagram += `  ${serviceName}[["${serviceName}"]]\n`;
      diagram += `  style ${serviceName} fill:#ff6b6b,stroke:#c92a2a\n`;

      // Add upstream
      for (const dep of upstream.allDependencies) {
        const edgeKey = `${serviceName}->${dep}`;
        if (!addedEdges.has(edgeKey)) {
          diagram += `  ${serviceName} --> ${dep}\n`;
          addedEdges.add(edgeKey);
        }
      }

      // Add downstream
      for (const affected of downstream.totalAffected) {
        const edgeKey = `${affected}->${serviceName}`;
        if (!addedEdges.has(edgeKey)) {
          diagram += `  ${affected} --> ${serviceName}\n`;
          addedEdges.add(edgeKey);
        }
      }
    } else {
      // Generate full diagram
      for (const [name, service] of Object.entries(this.services)) {
        for (const dep of (service.dependencies || [])) {
          const edgeKey = `${name}->${dep}`;
          if (!addedEdges.has(edgeKey)) {
            diagram += `  ${name} --> ${dep}\n`;
            addedEdges.add(edgeKey);
          }
        }
      }
    }

    return diagram;
  }
}

// Singleton instance
const impactAnalyzer = new ImpactAnalyzer();

// Port to service name mapping for Prometheus discovery
const portToServiceMap = {};
for (const [name, service] of Object.entries(serviceDependencies.services)) {
  if (service.port) {
    portToServiceMap[service.port] = name;
  }
}

/**
 * Health of every configured service by asking it directly (used when Prometheus is not running): an HTTP GET of /health
 * for services with a port, a plain TCP connect for databases and caches. Ports come from service-dependencies.json only.
 */
async function probeServices(timeoutMs = 1500) {
  const probeHttp = (port, path) => new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: timeoutMs, agent: false }, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
  const probeTcp = (port) => new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port, timeout: timeoutMs }, () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => resolve(false));
  });
  const entries = await Promise.all(Object.entries(serviceDependencies.services).map(async ([name, service]) => {
    if (!service.port) return [name, undefined];
    const raw = ['database', 'cache', 'infrastructure'].includes(service.type);
    return [name, raw ? await probeTcp(service.port) : await probeHttp(service.port, service.type === 'ui' ? '/' : '/health')];
  }));
  return Object.fromEntries(entries.filter(([, up]) => up !== undefined));
}

/**
 * Fetch live health status: from Prometheus when it runs, otherwise by probing the services directly.
 * Resolves { healthMap, source } or null when neither works.
 */
async function fetchLiveHealthStatus() {
  const viaPrometheus = await fetchPrometheusHealth();
  if (viaPrometheus) return { healthMap: viaPrometheus, source: 'prometheus' };
  try {
    return { healthMap: await probeServices(), source: 'direct health checks' };
  } catch (error) {
    console.error('Failed to probe service health:', error.message);
    return null;
  }
}

/** Live health status from Prometheus, or null when it is not reachable. */
async function fetchPrometheusHealth() {
  const PROMETHEUS_URL = process.env.PROMETHEUS_URL || 'http://localhost:9090';
  
  try {
    const response = await fetch(`${PROMETHEUS_URL}/api/v1/targets`, { signal: AbortSignal.timeout(2000) });
    const data = await response.json();
    
    if (data.status !== 'success') {
      return null;
    }
    
    const healthMap = {};
    for (const target of data.data.activeTargets || []) {
      // Extract port from instance (e.g., "host.docker.internal:3001" -> 3001)
      const portMatch = target.labels?.instance?.match(/:(\d+)$/);
      if (portMatch) {
        const port = parseInt(portMatch[1]);
        const serviceName = portToServiceMap[port];
        if (serviceName) {
          healthMap[serviceName] = target.health === 'up';
        }
      }
      // Also map by job name
      if (target.labels?.job) {
        healthMap[target.labels.job] = target.health === 'up';
      }
    }
    
    return healthMap;
  } catch (error) {
    console.error('Failed to fetch Prometheus health:', error.message);
    return null;
  }
}

// Export routes handler
function setupImpactAnalysisRoutes(app) {
  // Get all services info
  app.get('/api/impact-analysis/services', (req, res) => {
    res.json({
      success: true,
      data: {
        services: serviceDependencies.services,
        impactGroups: serviceDependencies.impactGroups,
        serviceCount: Object.keys(serviceDependencies.services).length
      }
    });
  });

  // NEW: Get only LIVE/RUNNING services (filtered by Prometheus health)
  app.get('/api/impact-analysis/services/live', async (req, res) => {
    try {
      const live = await fetchLiveHealthStatus();
      
      if (!live) {
        return res.status(503).json({
          success: false,
          error: 'Unable to determine which services are running'
        });
      }
      const { healthMap, source } = live;
      
      // Filter to only running services
      const liveServices = {};
      let runningCount = 0;
      let stoppedCount = 0;
      
      for (const [name, service] of Object.entries(serviceDependencies.services)) {
        const isRunning = healthMap[name] === true;
        if (isRunning) {
          liveServices[name] = { ...service, status: 'running' };
          runningCount++;
        } else {
          stoppedCount++;
        }
      }
      
      // Filter graph to only include running services
      const liveGraph = impactAnalyzer.getServiceGraphData();
      liveGraph.nodes = liveGraph.nodes.filter(n => healthMap[n.id] === true);
      liveGraph.edges = liveGraph.edges.filter(e => 
        healthMap[e.from] === true && healthMap[e.to] === true
      );
      
      res.json({
        success: true,
        data: {
          services: liveServices,
          serviceCount: runningCount,
          stoppedCount,
          totalConfigured: Object.keys(serviceDependencies.services).length,
          graph: liveGraph,
          healthMap,
          source
        }
      });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // NEW: Get health status of all configured services
  app.get('/api/impact-analysis/health', async (req, res) => {
    try {
      const live = await fetchLiveHealthStatus();
      const healthMap = live?.healthMap ?? null;
      
      const serviceHealth = [];
      for (const [name, service] of Object.entries(serviceDependencies.services)) {
        serviceHealth.push({
          name,
          port: service.port,
          type: service.type,
          status: healthMap?.[name] === true ? 'running' : 
                  healthMap?.[name] === false ? 'down' : 'unknown',
          impactLevel: impactAnalyzer.getImpactLevel(name)
        });
      }
      
      const summary = {
        running: serviceHealth.filter(s => s.status === 'running').length,
        down: serviceHealth.filter(s => s.status === 'down').length,
        unknown: serviceHealth.filter(s => s.status === 'unknown').length,
        total: serviceHealth.length
      };
      
      res.json({
        success: true,
        data: {
          services: serviceHealth,
          summary,
          prometheusConnected: live?.source === 'prometheus',
          source: live?.source ?? null
        }
      });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Get downstream impact analysis
  app.get('/api/impact-analysis/downstream/:serviceName', (req, res) => {
    const { serviceName } = req.params;
    
    if (!serviceDependencies.services[serviceName]) {
      return res.status(404).json({
        success: false,
        error: `Service '${serviceName}' not found`
      });
    }

    const impact = impactAnalyzer.analyzeDownstreamImpact(serviceName);
    res.json({ success: true, data: impact });
  });

  // Get upstream dependencies
  app.get('/api/impact-analysis/upstream/:serviceName', (req, res) => {
    const { serviceName } = req.params;
    
    if (!serviceDependencies.services[serviceName]) {
      return res.status(404).json({
        success: false,
        error: `Service '${serviceName}' not found`
      });
    }

    const dependencies = impactAnalyzer.analyzeUpstreamDependencies(serviceName);
    res.json({ success: true, data: dependencies });
  });

  // Get dependency tree
  app.get('/api/impact-analysis/tree/:serviceName', (req, res) => {
    const { serviceName } = req.params;
    const { direction = 'downstream' } = req.query;
    
    if (!serviceDependencies.services[serviceName]) {
      return res.status(404).json({
        success: false,
        error: `Service '${serviceName}' not found`
      });
    }

    const tree = impactAnalyzer.getDependencyTree(serviceName, direction);
    res.json({ success: true, data: tree });
  });

  // Get service graph data (for visualization)
  app.get('/api/impact-analysis/graph', (req, res) => {
    const graphData = impactAnalyzer.getServiceGraphData();
    res.json({ success: true, data: graphData });
  });

  // Get Mermaid diagram
  app.get('/api/impact-analysis/diagram', (req, res) => {
    const { service } = req.query;
    const diagram = impactAnalyzer.generateMermaidDiagram(service || null);
    res.json({ success: true, data: { mermaid: diagram } });
  });

  // NEW: Get frontend page to API mappings
  app.get('/api/impact-analysis/page-mappings', (req, res) => {
    const pages = serviceDependencies.frontendPages || {};
    const features = serviceDependencies.featureToServices || {};
    
    // Build service-to-page reverse mapping
    const serviceToPages = {};
    for (const [pageId, page] of Object.entries(pages)) {
      for (const api of page.apis || []) {
        if (!serviceToPages[api.service]) {
          serviceToPages[api.service] = [];
        }
        serviceToPages[api.service].push({
          page: pageId,
          pageName: page.name,
          route: page.route,
          endpoint: api.endpoint,
          method: api.method
        });
      }
    }
    
    res.json({
      success: true,
      data: {
        pages,
        features,
        serviceToPages,
        pageCount: Object.keys(pages).length,
        featureCount: Object.keys(features).length
      }
    });
  });

  // NEW: Get APIs called by a specific page
  app.get('/api/impact-analysis/page/:pageId', (req, res) => {
    const { pageId } = req.params;
    const pages = serviceDependencies.frontendPages || {};
    
    if (!pages[pageId]) {
      return res.status(404).json({
        success: false,
        error: `Page '${pageId}' not found`,
        availablePages: Object.keys(pages)
      });
    }
    
    const page = pages[pageId];
    const servicesUsed = [...new Set(page.apis.map(a => a.service))];
    
    res.json({
      success: true,
      data: {
        page: pageId,
        ...page,
        servicesUsed,
        serviceCount: servicesUsed.length,
        apiCount: page.apis.length
      }
    });
  });

  // NEW: Get pages that use a specific service
  app.get('/api/impact-analysis/service/:serviceName/pages', (req, res) => {
    const { serviceName } = req.params;
    const pages = serviceDependencies.frontendPages || {};
    
    const usingPages = [];
    for (const [pageId, page] of Object.entries(pages)) {
      const matchingApis = page.apis.filter(a => a.service === serviceName);
      if (matchingApis.length > 0) {
        usingPages.push({
          page: pageId,
          name: page.name,
          route: page.route,
          apis: matchingApis
        });
      }
    }
    
    res.json({
      success: true,
      data: {
        service: serviceName,
        serviceInfo: serviceDependencies.services[serviceName],
        pages: usingPages,
        pageCount: usingPages.length,
        totalApiCalls: usingPages.reduce((sum, p) => sum + p.apis.length, 0)
      }
    });
  });

  // NEW: Get feature to services mapping
  app.get('/api/impact-analysis/features', (req, res) => {
    const features = serviceDependencies.featureToServices || {};
    const pages = serviceDependencies.frontendPages || {};
    
    // Enrich features with full page info
    const enrichedFeatures = {};
    for (const [featureId, feature] of Object.entries(features)) {
      enrichedFeatures[featureId] = {
        ...feature,
        pageDetails: (feature.pages || []).map(pageId => ({
          id: pageId,
          ...pages[pageId]
        }))
      };
    }
    
    res.json({
      success: true,
      data: {
        features: enrichedFeatures,
        featureCount: Object.keys(features).length
      }
    });
  });

  // NEW: Get service impact on UI (what pages break if service fails)
  app.get('/api/impact-analysis/service/:serviceName/ui-impact', (req, res) => {
    const { serviceName } = req.params;
    const pages = serviceDependencies.frontendPages || {};
    const features = serviceDependencies.featureToServices || {};
    
    // Find directly affected pages
    const directPages = [];
    for (const [pageId, page] of Object.entries(pages)) {
      const matchingApis = page.apis.filter(a => a.service === serviceName);
      if (matchingApis.length > 0) {
        directPages.push({
          page: pageId,
          name: page.name,
          route: page.route,
          affectedApis: matchingApis,
          severity: matchingApis.length === page.apis.length ? 'critical' : 
                   matchingApis.length > page.apis.length / 2 ? 'high' : 'medium'
        });
      }
    }
    
    // Find affected features
    const affectedFeatures = [];
    for (const [featureId, feature] of Object.entries(features)) {
      if (feature.services.includes(serviceName)) {
        affectedFeatures.push({
          feature: featureId,
          description: feature.description,
          affectedPages: feature.pages
        });
      }
    }
    
    // Calculate overall UI impact
    const totalPages = Object.keys(pages).length;
    const impactPercentage = Math.round((directPages.length / totalPages) * 100);
    
    res.json({
      success: true,
      data: {
        service: serviceName,
        serviceInfo: serviceDependencies.services[serviceName],
        uiImpact: {
          affectedPages: directPages,
          affectedPageCount: directPages.length,
          totalPages,
          impactPercentage,
          affectedFeatures,
          affectedFeatureCount: affectedFeatures.length,
          severity: impactPercentage > 50 ? 'critical' : 
                   impactPercentage > 25 ? 'high' : 
                   impactPercentage > 10 ? 'medium' : 'low'
        }
      }
    });
  });

  // Get full impact report

  app.get('/api/impact-analysis/report/:serviceName', (req, res) => {
    const { serviceName } = req.params;
    
    if (!serviceDependencies.services[serviceName]) {
      return res.status(404).json({
        success: false,
        error: `Service '${serviceName}' not found`
      });
    }

    const report = {
      service: serviceName,
      serviceInfo: serviceDependencies.services[serviceName],
      impactLevel: impactAnalyzer.getImpactLevel(serviceName),
      upstream: impactAnalyzer.analyzeUpstreamDependencies(serviceName),
      downstream: impactAnalyzer.analyzeDownstreamImpact(serviceName),
      tree: {
        upstream: impactAnalyzer.getDependencyTree(serviceName, 'upstream'),
        downstream: impactAnalyzer.getDependencyTree(serviceName, 'downstream')
      },
      mermaidDiagram: impactAnalyzer.generateMermaidDiagram(serviceName)
    };

    res.json({ success: true, data: report });
  });
}

export {
  ImpactAnalyzer,
  impactAnalyzer,
  setupImpactAnalysisRoutes,
  serviceDependencies
};
