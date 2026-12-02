
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { cmdbService } from "@/services/CMDBService";
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, type FilterChip } from '@/components/list';
import { useUrlListState } from '@/hooks/useUrlListState';
import type { ListStateOptions } from '@/lib/list-state';
import * as d3 from "d3";
import { 
  Plus, 
  GitBranch, 
  Maximize, 
  RefreshCw,
  Network,
  Settings,
  Trash2
} from 'lucide-react';

interface ConfigurationItem {
  id: string;
  name: string;
  type: string;
  environment: string;
}

interface Relationship {
  id: string;
  source_id: string;
  target_id: string;
  relationship_type: string;
  source?: ConfigurationItem;
  target?: ConfigurationItem;
  source_name?: string;
  target_name?: string;
}

const typeLabel = (value: string) => value.replace(/_/g, ' ');

interface GraphNode extends d3.SimulationNodeDatum {
  id: string;
  name: string;
  type: string;
  environment: string;
}

interface GraphLink extends d3.SimulationLinkDatum<GraphNode> {
  source: string | GraphNode;
  target: string | GraphNode;
  relationship_type: string;
}

// Shares a page with other tabs (?tab=...), so its parameters are prefixed. The list is loaded whole, so it is filtered here.
const REL_LIST_OPTIONS: ListStateOptions = { prefix: 'rel', filters: { type: {} }, defaultSize: 25 };

export const RelationshipViewer: React.FC = () => {
  const { toast } = useToast();
  const { tenantId } = useAuth();
  const svgRef = useRef<SVGSVGElement>(null);
  const [cis, setCis] = useState<ConfigurationItem[]>([]);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [loading, setLoading] = useState(true);
  const [renderError, setRenderError] = useState(false);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [newRelationship, setNewRelationship] = useState({
    source_id: '',
    target_id: '',
    relationship_type: 'depends_on'
  });

  // Add D3 check and debug info

  useEffect(() => {
    if (tenantId) {
      loadData();
    }
  }, [tenantId]);

  useEffect(() => {
    if (relationships.length > 0 && cis.length > 0 && svgRef.current) {
      // Add a small delay to ensure DOM is ready
      const timeoutId = setTimeout(() => {
        renderGraph();
      }, 100);
      return () => clearTimeout(timeoutId);
    }
  }, [relationships, cis]);

  const relList = useUrlListState(REL_LIST_OPTIONS);
  const relTypeOptions = useMemo(
    () => [...new Set(relationships.map((r: any) => String(r.relationship_type)))].map((value) => ({ value, label: typeLabel(value) })),
    [relationships],
  );
  const visibleRelationships = useMemo(() => {
    const q = relList.state.q.trim().toLowerCase();
    return relationships.filter((r: any) => {
      if (relList.state.filters.type && r.relationship_type !== relList.state.filters.type) return false;
      if (!q) return true;
      return [r.source?.name ?? r.source_name, r.target?.name ?? r.target_name].some((name) => String(name ?? '').toLowerCase().includes(q));
    });
  }, [relationships, relList.state.q, relList.state.filters.type]);
  const pagedRelationships = visibleRelationships.slice((relList.state.page - 1) * relList.state.size, relList.state.page * relList.state.size);
  const relChips: FilterChip[] = [];
  if (relList.state.q) relChips.push({ key: 'q', label: `Search: “${relList.state.q}”`, onRemove: () => relList.setQuery('') });
  if (relList.state.filters.type) relChips.push({ key: 'type', label: `Relationship: ${typeLabel(relList.state.filters.type)}`, onRemove: () => relList.setFilter('type', '') });

  const loadData = async () => {
    try {
      setLoading(true);
      
      // Load real relationships from API
      const relationshipsResponse = await cmdbService.getRelationships({ page: 1, limit: 100 });
      
      const relationshipsData = relationshipsResponse.relationships || [];
      
      // Load real configuration items
      const cisResponse = await cmdbService.getConfigurationItems({ page: 1, limit: 100 });
      
      const cisData = cisResponse.data || cisResponse.configuration_items || [];
      
      // Update state with real data
      setRelationships(relationshipsData);
      setCis(cisData);
      
    } catch (error) {
      console.error('🔗 Failed to load relationship data:', error);
      toast({
        title: "Error",
        description: "Failed to load relationship data from API",
        variant: "destructive",
      });
      
      // Fallback to empty arrays instead of mock data
      setRelationships([]);
      setCis([]);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteRelationship = async (id: string) => {
    try {
      await cmdbService.deleteRelationship(id);
      setRelationships((current) => current.filter((r) => r.id !== id));
      toast({ title: 'Relationship removed' });
    } catch (error) {
      toast({ title: 'Could not remove the relationship', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  };

  const renderGraph = () => {
    try {
      if (!svgRef.current) return;

      const svg = d3.select(svgRef.current);
      svg.selectAll("*").remove();

      // Ensure SVG has dimensions
      const svgElement = svgRef.current;
      const computedStyle = window.getComputedStyle(svgElement);
      const svgWidth = svgElement.clientWidth || parseInt(computedStyle.width) || 800;
      const svgHeight = svgElement.clientHeight || parseInt(computedStyle.height) || 600;

      const width = Math.max(svgWidth, 400);
      const height = Math.max(svgHeight, 300);

      // Create nodes from CIs that have relationships
      const connectedCIIds = new Set([
        ...relationships.map(r => r.source_id),
        ...relationships.map(r => r.target_id)
      ]);

      const nodes: GraphNode[] = cis
        .filter(ci => connectedCIIds.has(ci.id))
      .map(ci => ({
        id: ci.id,
        name: ci.name,
        type: ci.type,
        environment: ci.environment
      }));

    const links: GraphLink[] = relationships.map(r => ({
      source: r.source_id,
      target: r.target_id,
      relationship_type: r.relationship_type
    }));

    const simulation = d3.forceSimulation(nodes)
      .force("link", d3.forceLink(links).id((d: any) => d.id).distance(150))
      .force("charge", d3.forceManyBody().strength(-300))
      .force("center", d3.forceCenter(width / 2, height / 2));

    const g = svg.append("g");

    // Add zoom behavior
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.1, 4])
      .on("zoom", (event) => {
        g.attr("transform", event.transform);
      });

    svg.call(zoom);

    // Create arrow markers for directed relationships
    svg.append("defs").selectAll("marker")
      .data(["depends_on", "hosted_on", "connects_to", "part_of", "manages", "monitors"])
      .enter().append("marker")
      .attr("id", d => `arrow-${d}`)
      .attr("viewBox", "0 -5 10 10")
      .attr("refX", 25)
      .attr("refY", 0)
      .attr("markerWidth", 6)
      .attr("markerHeight", 6)
      .attr("orient", "auto")
      .append("path")
      .attr("d", "M0,-5L10,0L0,5")
      .style("fill", "#666");

    // Create links
    const link = g.append("g")
      .selectAll("line")
      .data(links)
      .enter().append("line")
      .style("stroke", "#666")
      .style("stroke-width", 2)
      .attr("marker-end", (d: any) => `url(#arrow-${d.relationship_type})`);

    // Create link labels
    const linkLabel = g.append("g")
      .selectAll("text")
      .data(links)
      .enter().append("text")
      .style("font-size", "10px")
      .style("fill", "#666")
      .style("text-anchor", "middle")
      .text((d: any) => d.relationship_type.replace('_', ' '));

    // Create nodes
    const node = g.append("g")
      .selectAll("circle")
      .data(nodes)
      .enter().append("circle")
      .attr("r", 20)
      .style("fill", (d: any) => getNodeColor(d.type))
      .style("stroke", "#fff")
      .style("stroke-width", 2)
      .call(d3.drag<SVGCircleElement, GraphNode>()
        .on("start", (event, d) => {
          if (!event.active) simulation.alphaTarget(0.3).restart();
          d.fx = d.x;
          d.fy = d.y;
        })
        .on("drag", (event, d) => {
          d.fx = event.x;
          d.fy = event.y;
        })
        .on("end", (event, d) => {
          if (!event.active) simulation.alphaTarget(0);
          d.fx = null;
          d.fy = null;
        }));

    // Create node labels
    const nodeLabel = g.append("g")
      .selectAll("text")
      .data(nodes)
      .enter().append("text")
      .style("font-size", "12px")
      .style("text-anchor", "middle")
      .style("dominant-baseline", "central")
      .style("pointer-events", "none")
      .text((d: any) => d.name.length > 15 ? d.name.substring(0, 12) + "..." : d.name);

    // Add tooltips
    node.append("title")
      .text((d: any) => `${d.name}\nType: ${d.type}\nEnvironment: ${d.environment}`);

    simulation.on("tick", () => {
      link
        .attr("x1", (d: any) => d.source.x)
        .attr("y1", (d: any) => d.source.y)
        .attr("x2", (d: any) => d.target.x)
        .attr("y2", (d: any) => d.target.y);

      linkLabel
        .attr("x", (d: any) => (d.source.x + d.target.x) / 2)
        .attr("y", (d: any) => (d.source.y + d.target.y) / 2);

      node
        .attr("cx", (d: any) => d.x)
        .attr("cy", (d: any) => d.y);

      nodeLabel
        .attr("x", (d: any) => d.x)
        .attr("y", (d: any) => d.y);
    });
    } catch (error) {
      console.error('Error rendering graph:', error);
      setRenderError(true);
      toast({
        title: "Graph Rendering Error",
        description: "Failed to render relationship graph. Showing list view instead.",
        variant: "destructive",
      });
    }
  };

  const getNodeColor = (type: string) => {
    const colors: { [key: string]: string } = {
      virtual_machine: "#3b82f6",
      database: "#10b981",
      web_app: "#f59e0b",
      storage_account: "#8b5cf6",
      network: "#ef4444",
      service: "#06b6d4",
      application: "#84cc16"
    };
    return colors[type] || "#6b7280";
  };

  const handleCreateRelationship = async () => {
    try {
      setLoading(true);
      
      // Create relationship via API
      const createdRelationship = await cmdbService.createRelationship({
        source_id: newRelationship.source_id,
        target_id: newRelationship.target_id,
        relationship_type: newRelationship.relationship_type
      });

      toast({
        title: "Success",
        description: "Relationship created successfully",
      });

      // Reset form and close dialog
      setIsAddDialogOpen(false);
      setNewRelationship({
        source_id: '',
        target_id: '',
        relationship_type: 'depends_on'
      });
      
      // Reload data to reflect changes
      await loadData();
    } catch (error) {
      console.error('Error creating relationship:', error);
      toast({
        title: "Error",
        description: "Failed to create relationship",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <RefreshCw className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h3 className="text-lg font-semibold">Relationship Viewer</h3>
          <p className="text-muted-foreground">
            Visualize dependencies and relationships between configuration items
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={loadData}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4 mr-2" />
                Add Relationship
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add New Relationship</DialogTitle>
                <DialogDescription>
                  Create a relationship between two configuration items
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="source">Source CI</Label>
                  <Select value={newRelationship.source_id} onValueChange={(value) => setNewRelationship({ ...newRelationship, source_id: value })}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select source CI" />
                    </SelectTrigger>
                    <SelectContent>
                      {cis.map((ci) => (
                        <SelectItem key={ci.id} value={ci.id}>
                          {ci.name} ({ci.type})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="target">Target CI</Label>
                  <Select value={newRelationship.target_id} onValueChange={(value) => setNewRelationship({ ...newRelationship, target_id: value })}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select target CI" />
                    </SelectTrigger>
                    <SelectContent>
                      {cis.map((ci) => (
                        <SelectItem key={ci.id} value={ci.id}>
                          {ci.name} ({ci.type})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="relationship_type">Relationship Type</Label>
                  <Select value={newRelationship.relationship_type} onValueChange={(value) => setNewRelationship({ ...newRelationship, relationship_type: value })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="depends_on">Depends On</SelectItem>
                      <SelectItem value="hosted_on">Hosted On</SelectItem>
                      <SelectItem value="connects_to">Connects To</SelectItem>
                      <SelectItem value="part_of">Part Of</SelectItem>
                      <SelectItem value="manages">Manages</SelectItem>
                      <SelectItem value="monitors">Monitors</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex justify-end space-x-2 pt-4">
                <Button variant="outline" onClick={() => setIsAddDialogOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={handleCreateRelationship}>Create Relationship</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Graph Visualization */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center space-x-2">
            <Network className="h-5 w-5" />
            <span>Dependency Graph</span>
          </CardTitle>
          <CardDescription>
            Interactive visualization of configuration item relationships
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!renderError ? (
            <div className="border rounded-lg overflow-hidden">
              <svg
                ref={svgRef}
                width="100%"
                height="600"
                viewBox="0 0 800 600"
                className="bg-muted/50"
              />
            </div>
          ) : (
            <div className="border rounded-lg p-4 bg-muted/50">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold">Relationship List View</h3>
                <Button 
                  onClick={() => {
                    setRenderError(false);
                    setTimeout(() => renderGraph(), 100);
                  }}
                  variant="outline"
                  size="sm"
                >
                  <RefreshCw className="h-4 w-4 mr-2" />
                  Retry Graph
                </Button>
              </div>
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {relationships.map(rel => (
                  <div key={rel.id} className="p-3 bg-card rounded border flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium">{rel.source?.name ?? rel.source_name}</span>
                      <span className="text-muted-foreground">→</span>
                      <span className="font-medium">{rel.target?.name ?? rel.target_name}</span>
                    </div>
                    <span className="text-sm text-muted-foreground bg-muted/50 px-2 py-1 rounded">
                      {typeLabel(rel.relationship_type)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="mt-4 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            <div className="flex items-center space-x-2">
              <div className="w-4 h-4 rounded-full bg-blue-500"></div>
              <span>Virtual Machine</span>
            </div>
            <div className="flex items-center space-x-2">
              <div className="w-4 h-4 rounded-full bg-green-500"></div>
              <span>Database</span>
            </div>
            <div className="flex items-center space-x-2">
              <div className="w-4 h-4 rounded-full bg-yellow-500"></div>
              <span>Web App</span>
            </div>
            <div className="flex items-center space-x-2">
              <div className="w-4 h-4 rounded-full bg-purple-500"></div>
              <span>Storage</span>
            </div>
            <div className="flex items-center space-x-2">
              <div className="w-4 h-4 rounded-full bg-red-500"></div>
              <span>Network</span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Relationships List */}
      <Card>
        <CardHeader>
          <CardTitle>Relationships ({relationships.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <ListToolbar
            className="mb-4"
            query={relList.state.q}
            onQueryChange={relList.setQuery}
            searchLabel="Search relationships"
            searchPlaceholder="Search by item name"
            chips={relChips}
            onClearAll={relList.clearFilters}
            summary={relChips.length > 0 ? `${visibleRelationships.length} of ${relationships.length} relationships match` : undefined}
          >
            <FilterSelect label="Relationship" anyLabel="All relationship types" value={relList.state.filters.type} onChange={(v) => relList.setFilter('type', v)} options={relTypeOptions} />
          </ListToolbar>
          <div className="space-y-2">
            {pagedRelationships.map((rel) => (
              <div key={rel.id} className="flex items-center justify-between p-3 border rounded-lg">
                <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                  <GitBranch className="h-4 w-4 text-muted-foreground" />
                  <span className="font-medium">{rel.source?.name ?? rel.source_name ?? 'Unknown item'}</span>
                  <span className="text-muted-foreground">{typeLabel(rel.relationship_type)}</span>
                  <span className="font-medium">{rel.target?.name ?? rel.target_name ?? 'Unknown item'}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 shrink-0"
                  aria-label={`Remove relationship between ${rel.source?.name ?? rel.source_name} and ${rel.target?.name ?? rel.target_name}`}
                  onClick={() => handleDeleteRelationship(rel.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
          {visibleRelationships.length === 0 && (
            <ListEmptyState filtered={relChips.length > 0} onClear={relList.clearFilters} title="No relationships defined yet" hint="Link configuration items to see how they depend on each other." noun="relationships" />
          )}
          <ListPagination page={relList.state.page} size={relList.state.size} total={visibleRelationships.length} onPageChange={relList.setPage} onSizeChange={relList.setSize} noun="relationships" className="mt-4" />
        </CardContent>
      </Card>
    </div>
  );
};
