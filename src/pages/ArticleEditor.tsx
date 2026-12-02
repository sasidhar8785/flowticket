import React, { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { knowledgeBaseService, KBArticle, KBCategory } from "@/services/KnowledgeBaseService";
import { 
  Save, 
  Eye, 
  FileText,
  Upload,
  Link2,
  Image,
  Bold,
  Italic,
  List,
  ListOrdered,
  Quote,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Undo,
  Redo,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Table,
  ArrowLeft,
  Clock,
  Tag,
  User,
  Calendar,
  Settings,
  BookOpen,
  AlertCircle,
  CheckCircle
} from 'lucide-react';
import { useAuth } from "@/contexts/AuthContext";
import { can } from "@/lib/permissions";
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { renderRichContent } from '@/lib/safe-content';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, focusFirstInvalidSoon } from '@/lib/validation';

const SUMMARY_MAX = LIMITS.summary;
const CONTENT_MAX = 200000;
const TAG_MAX = 40;
const TAGS_MAX = 20;

interface EditorState {
  title: string;
  summary: string;
  content: string;
  category_id: string;
  tags: string[];
  status: 'draft' | 'review' | 'published';
  metadata: Record<string, any>;
}

export const ArticleEditor: React.FC = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { id } = useParams();
  const isEditing = Boolean(id);

  // Editor state
  const [editorState, setEditorState] = useState<EditorState>({
    title: '',
    summary: '',
    content: '',
    category_id: '',
    tags: [],
    status: 'draft',
    metadata: {}
  });

  const [categories, setCategories] = useState<KBCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [searchParams] = useSearchParams();
  // Customers can read articles through this page but never edit: they always get the read-only preview
  const readOnly = !can(user, 'kb.write');
  const [previewMode, setPreviewMode] = useState(readOnly || searchParams.get('preview') === '1');
  const [autoSaveStatus, setAutoSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [tagInput, setTagInput] = useState('');
  const [problems, setProblems] = useState<{ title?: string; category?: string; content?: string; tag?: string }>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  // The id of the article being edited. A new article gets its id from the first auto-save, so later saves update
  // that draft instead of creating another one.
  const articleIdRef = useRef<string | undefined>(id);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: !readOnly && isDirty });

  // Editor refs
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const autoSaveRef = useRef<NodeJS.Timeout>();

  // Load data
  useEffect(() => {
    loadCategories();
    if (isEditing) {
      loadArticle();
    }
  }, [id]);

  // Auto-save functionality
  useEffect(() => {
    if (!readOnly && isDirty && editorState.title.trim()) {
      if (autoSaveRef.current) {
        clearTimeout(autoSaveRef.current);
      }
      
      autoSaveRef.current = setTimeout(() => {
        autoSave();
      }, 2000); // Auto-save after 2 seconds of inactivity
    }

    return () => {
      if (autoSaveRef.current) {
        clearTimeout(autoSaveRef.current);
      }
    };
  }, [editorState, isDirty]);

  const loadCategories = async () => {
    try {
      const response = await knowledgeBaseService.getCategories();
      setCategories(response);
    } catch (error) {
      console.error('Failed to load categories:', error);
      toast({ title: "Couldn't load categories", description: 'The category list is unavailable right now.', variant: 'destructive' });
    }
  };

  const loadArticle = async () => {
    if (!id) return;
    
    try {
      setLoading(true);
      const article = await knowledgeBaseService.getArticle(id);
      setEditorState({
        title: article.title,
        summary: article.summary,
        content: article.content,
        category_id: article.category_id,
        tags: article.tags,
        status: article.status === 'archived' ? 'draft' : article.status,
        metadata: article.metadata || {}
      });
    } catch (error) {
      console.error('Failed to load article:', error);
      toast({
        title: "Error",
        description: "Failed to load article",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const autoSave = async () => {
    if (!editorState.title.trim()) return;
    
    try {
      setAutoSaveStatus('saving');
      
      if (articleIdRef.current) {
        await knowledgeBaseService.updateArticle(articleIdRef.current, editorState);
      } else {
        // For new articles, create as draft
        const newArticle = await knowledgeBaseService.createArticle({
          ...editorState,
          status: 'draft'
        });
        articleIdRef.current = newArticle.id;
        // Update URL to editing mode
        window.history.replaceState(null, '', `/knowledge-base/editor/${newArticle.id}`);
      }
      
      setAutoSaveStatus('saved');
      setIsDirty(false);
    } catch (error) {
      console.error('Auto-save failed:', error);
      setAutoSaveStatus('error');
    }
  };

  const handleSave = async (publish: boolean = false) => {
    if (saving) return;
    setSaveError(null);
    const found: typeof problems = {};
    if (!editorState.title.trim()) found.title = 'Enter a title for the article.';
    if (!editorState.category_id) found.category = 'Choose a category.';
    if (publish && !editorState.content.trim()) found.content = 'Write the article text before publishing.';
    setProblems(found);
    if (Object.keys(found).length > 0) {
      if (previewMode && !readOnly) setPreviewMode(false);
      focusFirstInvalidSoon();
      return;
    }

    try {
      setSaving(true);
      
      const articleData = {
        ...editorState,
        status: publish ? 'published' : editorState.status,
        metadata: {
          ...editorState.metadata,
          reading_time: estimateReadingTime(editorState.content),
          word_count: editorState.content.split(/\s+/).length
        }
      };

      let savedArticle: KBArticle;
      
      if (articleIdRef.current) {
        savedArticle = await knowledgeBaseService.updateArticle(articleIdRef.current, articleData);
      } else {
        savedArticle = await knowledgeBaseService.createArticle(articleData);
        articleIdRef.current = savedArticle.id;
      }

      toast({
        title: "Success",
        description: publish ? "Article published successfully" : "Article saved successfully",
      });

      setIsDirty(false);
      
      if (!isEditing) {
        navigate(`/knowledge-base/editor/${savedArticle.id}`, { replace: true });
      }
    } catch (error) {
      console.error('Failed to save article:', error);
      // Next to the buttons, with the reason; everything typed stays in the editor
      setSaveError(getErrorMessage(error, 'We could not save the article. Your text is still here. Try saving again.'));
    } finally {
      setSaving(false);
    }
  };

  const estimateReadingTime = (content: string): string => {
    const wordsPerMinute = 200;
    const words = content.split(/\s+/).length;
    const minutes = Math.ceil(words / wordsPerMinute);
    return `${minutes} minute${minutes !== 1 ? 's' : ''}`;
  };

  const updateEditorState = (updates: Partial<EditorState>) => {
    setEditorState(prev => ({ ...prev, ...updates }));
    setIsDirty(true);
    setSaveError(null);
    setProblems((p) => {
      const next = { ...p };
      if ('title' in updates) delete next.title;
      if ('category_id' in updates) delete next.category;
      if ('content' in updates) delete next.content;
      return next;
    });
  };

  const insertText = (before: string, after: string = '') => {
    const textarea = contentRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selectedText = editorState.content.substring(start, end);
    const newText = before + selectedText + after;
    
    const newContent = 
      editorState.content.substring(0, start) + 
      newText + 
      editorState.content.substring(end);
    
    updateEditorState({ content: newContent });
    
    // Set cursor position
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(
        start + before.length,
        start + before.length + selectedText.length
      );
    }, 0);
  };

  const handleAddTag = () => {
    const tag = tagInput.trim().toLowerCase();
    if (!tag) {
      setProblems((p) => ({ ...p, tag: 'Type a tag, then press Enter or Add.' }));
      return;
    }
    if (editorState.tags.includes(tag)) {
      setProblems((p) => ({ ...p, tag: `"${tag}" is already added.` }));
      return;
    }
    if (editorState.tags.length >= TAGS_MAX) {
      setProblems((p) => ({ ...p, tag: `You can add up to ${TAGS_MAX} tags.` }));
      return;
    }
    updateEditorState({ tags: [...editorState.tags, tag] });
    setProblems((p) => ({ ...p, tag: undefined }));
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    updateEditorState({
      tags: editorState.tags.filter(tag => tag !== tagToRemove)
    });
  };

  const renderPreview = () => {
    return (
      <div className="prose max-w-none">
        <h1>{editorState.title}</h1>
        <p className="text-lg text-muted-foreground mb-6">{editorState.summary}</p>
        <div dangerouslySetInnerHTML={{ __html: renderRichContent(editorState.content) }} />
      </div>
    );
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Card>
          <CardContent className="p-6">
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-4">
          <Button variant="outline" asChild>
            {/* A real link, so the unsaved-changes guard can intercept it */}
            <Link to="/knowledge-base">
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to knowledge base
            </Link>
          </Button>
          <div>
            <h1 className="text-2xl font-semibold flex items-center gap-2">
              <FileText className="h-6 w-6 text-blue-600" />
              {isEditing ? 'Edit article' : 'New article'}
            </h1>
            {(isEditing || autoSaveStatus === 'error') && (
              <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
                <div className="flex items-center gap-1">
                  <Clock className="h-4 w-4" />
                  Autosave: {autoSaveStatus === 'saving' ? 'saving…' :
                            autoSaveStatus === 'saved' ? 'saved' : 'failed, try saving again'}
                </div>
                {isDirty && (
                  <div className="flex items-center gap-1 text-orange-600 dark:text-orange-400">
                    <AlertCircle className="h-4 w-4" />
                    Unsaved changes
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {!readOnly && <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => setPreviewMode(!previewMode)}
          >
            <Eye className="h-4 w-4 mr-2" />
            {previewMode ? 'Edit' : 'Preview'}
          </Button>
          <Button
            variant="outline"
            onClick={() => handleSave(false)}
            disabled={saving}
          >
            <Save className="h-4 w-4 mr-2" />
            {saving ? 'Saving…' : 'Save draft'}
          </Button>
          <Button
            onClick={() => handleSave(true)}
            disabled={saving || editorState.status === 'published'}
          >
            <CheckCircle className="h-4 w-4 mr-2" />
            Publish
          </Button>
        </div>}
      </div>

      <FormAlert message={saveError} />

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Main Editor */}
        <div className="lg:col-span-3">
          <Card>
            <CardContent className="p-4 sm:p-6">
              {previewMode ? (
                <div className="min-h-[600px]">
                  {renderPreview()}
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Title */}
                  <FormField label="Title" id="title" required error={problems.title}>
                    {(f) => (
                      <Input
                        {...f}
                        value={editorState.title}
                        maxLength={LIMITS.short * 2}
                        onChange={(e) => updateEditorState({ title: e.target.value })}
                        placeholder="Article title"
                        className="text-lg font-medium"
                      />
                    )}
                  </FormField>

                  {/* Summary */}
                  <FormField label="Summary" id="summary" counter={{ value: editorState.summary.length, max: SUMMARY_MAX }}>
                    {(f) => (
                      <Textarea
                        {...f}
                        value={editorState.summary}
                        maxLength={SUMMARY_MAX}
                        onChange={(e) => updateEditorState({ summary: e.target.value })}
                        placeholder="One or two sentences that say what the article covers"
                        rows={3}
                      />
                    )}
                  </FormField>

                  {/* Editor Toolbar */}
                  <div className="border-b pb-4">
                    <div className="flex flex-wrap gap-2">
                      {/* Text Formatting */}
                      <div className="flex gap-1 border-r pr-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('**', '**')}
                          title="Bold"
                        >
                          <Bold className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('*', '*')}
                          title="Italic"
                        >
                          <Italic className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('`', '`')}
                          title="Code"
                        >
                          <Code className="h-4 w-4" />
                        </Button>
                      </div>

                      {/* Headings */}
                      <div className="flex gap-1 border-r pr-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('# ')}
                          title="Large heading"
                        >
                          <Heading1 className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('## ')}
                          title="Medium heading"
                        >
                          <Heading2 className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('### ')}
                          title="Small heading"
                        >
                          <Heading3 className="h-4 w-4" />
                        </Button>
                      </div>

                      {/* Lists */}
                      <div className="flex gap-1 border-r pr-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('- ')}
                          title="Bulleted list"
                        >
                          <List className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('1. ')}
                          title="Numbered list"
                        >
                          <ListOrdered className="h-4 w-4" />
                        </Button>
                      </div>

                      {/* Other */}
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('> ')}
                          title="Quote"
                        >
                          <Quote className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => insertText('[Link Text](url)')}
                          title="Link"
                        >
                          <Link2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Content Editor */}
                  <FormField
                    label="Content"
                    id="content"
                    required
                    error={problems.content}
                    counter={{ value: editorState.content.length, max: CONTENT_MAX }}
                    hint={`Supports Markdown formatting. Word count: ${editorState.content.trim() ? editorState.content.trim().split(/\s+/).length : 0} words`}
                  >
                    {(f) => (
                      <Textarea
                        {...f}
                        ref={contentRef}
                        value={editorState.content}
                        maxLength={CONTENT_MAX}
                        onChange={(e) => updateEditorState({ content: e.target.value })}
                        placeholder="Write the article here. You can format it with Markdown."
                        rows={20}
                        className="font-mono text-sm"
                      />
                    )}
                  </FormField>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Article settings */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                Article settings
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="category">Category<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
                <Select
                  value={editorState.category_id}
                  onValueChange={(value) => updateEditorState({ category_id: value })}
                >
                  <SelectTrigger id="category" aria-required="true" aria-invalid={!!problems.category} aria-describedby={problems.category ? 'category-error' : undefined}>
                    <SelectValue placeholder="Select category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        <div className="flex items-center gap-2">
                          <div 
                            className="w-3 h-3 rounded-full" 
                            style={{ backgroundColor: category.color }}
                          />
                          {category.name}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {problems.category && <p id="category-error" className="mt-2 text-sm text-destructive">{problems.category}</p>}
              </div>

              <div>
                <Label htmlFor="status">Status</Label>
                <Select
                  value={editorState.status}
                  onValueChange={(value: any) => updateEditorState({ status: value })}
                >
                  <SelectTrigger id="status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="review">In review</SelectItem>
                    <SelectItem value="published">Published</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Tags */}
              <div>
                <Label htmlFor="tag-input">Tags</Label>
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <Input
                      id="tag-input"
                      value={tagInput}
                      maxLength={TAG_MAX}
                      aria-invalid={!!problems.tag}
                      aria-describedby={problems.tag ? 'tag-error' : undefined}
                      onChange={(e) => { setTagInput(e.target.value); if (problems.tag) setProblems((p) => ({ ...p, tag: undefined })); }}
                      placeholder="Add a tag"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTag();
                        }
                      }}
                    />
                    <Button
                      variant="outline"
                      className="shrink-0"
                      onClick={handleAddTag}
                      aria-label="Add tag"
                    >
                      <Tag className="h-4 w-4" />
                    </Button>
                  </div>
                  {problems.tag && <p id="tag-error" className="text-sm text-destructive">{problems.tag}</p>}
                  {editorState.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {editorState.tags.map((tag) => (
                        <Badge
                          key={tag}
                          variant="secondary"
                          className="cursor-pointer"
                          onClick={() => handleRemoveTag(tag)}
                        >
                          {tag} ×
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Article details */}
          {isEditing && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4" />
                  Article details
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-2 text-sm [&>span]:min-w-0 [&>span]:break-all">
                  <User className="h-4 w-4 text-muted-foreground" />
                  <span>Author: {user?.email || 'You'}</span>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  <span>Created: {new Date().toLocaleDateString()}</span>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  <span>Reading time: {estimateReadingTime(editorState.content)}</span>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </div>
  );
};
