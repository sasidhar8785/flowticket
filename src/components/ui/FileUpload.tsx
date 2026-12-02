import React, { useCallback, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { useToast } from '@/hooks/use-toast';
import { ensureAuthToken } from '@/utils/auth-helper';
import { DEFAULT_UPLOAD_POLICY, UPLOAD_FILE_TYPES, supportedText } from '@/lib/upload-policy';
import { 
  Upload, 
  File, 
  Image, 
  FileText, 
  X, 
  Download,
  Eye,
  Loader2
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface AttachedFile {
  id: string;
  filename: string;
  originalName: string;
  size: number;
  mimeType: string;
  url: string;
  uploadedAt?: string;
  uploadedBy?: string;
}

interface FileUploadProps {
  ticketId?: string;
  attachedFiles?: AttachedFile[];
  onFilesChange?: (files: AttachedFile[]) => void;
  onUploadSuccess?: () => void;
  maxFileSize?: number; // in MB
  maxFiles?: number;
  allowedTypes?: string[];
  disabled?: boolean;
  className?: string;
}

const FileUpload: React.FC<FileUploadProps> = ({
  ticketId,
  attachedFiles = [],
  onFilesChange,
  onUploadSuccess,
  // Defaults come from the one shared policy (src/lib/upload-policy.ts); the server enforces the live values
  maxFileSize = DEFAULT_UPLOAD_POLICY.maxFileBytes / (1024 * 1024),
  maxFiles = DEFAULT_UPLOAD_POLICY.maxFiles,
  allowedTypes = [...new Set(UPLOAD_FILE_TYPES.map((t) => t.mime))],
  disabled = false,
  className
}) => {
  const { toast } = useToast();
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ [key: string]: number }>({});

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    if (disabled) return;
    
    if (attachedFiles.length + acceptedFiles.length > maxFiles) {
      toast({
        title: "Too many files",
        description: `Maximum ${maxFiles} files allowed`,
        variant: "destructive",
      });
      return;
    }

    setUploading(true);
    const newFiles: AttachedFile[] = [];

    for (const file of acceptedFiles) {
      try {
        // Validate file size
        if (file.size > maxFileSize * 1024 * 1024) {
          toast({
            title: "File too large",
            description: `${file.name} exceeds ${maxFileSize}MB limit`,
            variant: "destructive",
          });
          continue;
        }

        // Validate file type
        if (!allowedTypes.includes(file.type)) {
          toast({
            title: "File type not allowed",
            description: `${file.name} type (${file.type}) is not supported`,
            variant: "destructive",
          });
          continue;
        }

        // Simulate upload progress
        setUploadProgress(prev => ({ ...prev, [file.name]: 0 }));

        // Upload file
        const formData = new FormData();
        formData.append('files', file);
        if (ticketId) {
          formData.append('ticketId', ticketId);
        }

        // Simulate progress
        const progressInterval = setInterval(() => {
          setUploadProgress(prev => {
            const currentProgress = prev[file.name] || 0;
            if (currentProgress < 90) {
              return { ...prev, [file.name]: currentProgress + 10 };
            }
            return prev;
          });
        }, 100);

        // Get auth token for the request
        const authToken = ensureAuthToken();

        const response = await fetch('/api/files/upload', {
          method: 'POST',
          headers: {
            ...(authToken && { 'Authorization': `Bearer ${authToken}` })
            // Don't set Content-Type - let browser set it for multipart/form-data
          },
          body: formData,
        });

        clearInterval(progressInterval);

        if (response.ok) {
          const result = await response.json();
          if (result.success && result.files && result.files.length > 0) {
            const uploadedFile = result.files[0];
            newFiles.push({
              id: uploadedFile.id,
              filename: uploadedFile.filename,
              originalName: uploadedFile.originalName,
              size: uploadedFile.size,
              mimeType: uploadedFile.mimeType,
              url: `/api/files/files/${uploadedFile.filename}`, // Use API gateway path
              uploadedAt: new Date().toISOString()
            });

            setUploadProgress(prev => ({ ...prev, [file.name]: 100 }));
            
            toast({
              title: "File uploaded",
              description: `${file.name} uploaded successfully`,
            });

            // Call success callback to refresh attachments list
            onUploadSuccess?.();
          } else {
            throw new Error(result.errors?.[0]?.error || 'Upload failed');
          }
        } else {
          const error = await response.text();
          console.error('Response status:', response.status);
          console.error('Response text:', error);
          let errorMessage = 'Upload failed';
          try {
            const parsedError = JSON.parse(error);
            errorMessage = parsedError.message || errorMessage;
          } catch (e) {
            errorMessage = error || errorMessage;
          }
          throw new Error(errorMessage);
        }

      } catch (error) {
        console.error('Upload error:', error);
        toast({
          title: "Upload failed",
          description: `Failed to upload ${file.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
          variant: "destructive",
        });
      }
    }

    // Clean up progress tracking
    setTimeout(() => {
      setUploadProgress({});
    }, 1000);

    if (newFiles.length > 0 && onFilesChange) {
      onFilesChange([...attachedFiles, ...newFiles]);
    }

    setUploading(false);
  }, [attachedFiles, maxFiles, maxFileSize, allowedTypes, disabled, ticketId, toast, onFilesChange]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled: disabled || uploading,
    multiple: true,
    maxFiles: maxFiles - attachedFiles.length,
  });

  const handleRemoveFile = async (fileId: string) => {
    if (disabled) return;

    try {
      if (ticketId) {
        // Delete from server
        const authToken = ensureAuthToken();
        
        const response = await fetch(`/api/files/${fileId}`, {
          method: 'DELETE',
          headers: {
            ...(authToken && { 'Authorization': `Bearer ${authToken}` })
          }
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.message || 'Delete failed');
        }
      }

      // Remove from local state
      const updatedFiles = attachedFiles.filter(file => file.id !== fileId);
      if (onFilesChange) {
        onFilesChange(updatedFiles);
      }

      toast({
        title: "File removed",
        description: "File deleted successfully",
      });

    } catch (error) {
      console.error('Delete error:', error);
      toast({
        title: "Delete failed",
        description: error instanceof Error ? error.message : 'Failed to delete file',
        variant: "destructive",
      });
    }
  };

  const handleDownloadFile = (file: AttachedFile) => {
    if (file.url) {
      window.open(file.url, '_blank');
    }
  };

  const getFileIcon = (mimeType: string) => {
    if (mimeType.startsWith('image/')) return Image;
    if (mimeType.includes('pdf') || mimeType.includes('document')) return FileText;
    return File;
  };

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className={cn("space-y-4", className)}>
      {/* Upload Area */}
      {(!disabled && attachedFiles.length < maxFiles) && (
        <Card>
          <CardContent className="p-6">
            <div
              {...getRootProps()}
              className={cn(
                "border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors",
                isDragActive 
                  ? "border-primary bg-primary/5" 
                  : "border-gray-300 hover:border-primary hover:bg-gray-50",
                (disabled || uploading) && "opacity-50 cursor-not-allowed"
              )}
            >
              <input {...getInputProps()} />
              <Upload className="mx-auto h-12 w-12 text-gray-400 mb-4" />
              <div className="space-y-2">
                <p className="text-lg font-medium">
                  {isDragActive ? "Drop files here" : "Drop files here or click to upload"}
                </p>
                <p className="text-sm text-gray-500">
                  {supportedText({ ...DEFAULT_UPLOAD_POLICY, maxFiles, maxFileBytes: maxFileSize * 1024 * 1024 })}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Upload Progress */}
      {Object.keys(uploadProgress).length > 0 && (
        <Card>
          <CardContent className="p-4">
            <div className="space-y-2">
              {Object.entries(uploadProgress).map(([filename, progress]) => (
                <div key={filename} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="truncate">{filename}</span>
                    <span>{progress}%</span>
                  </div>
                  <Progress value={progress} className="h-2" />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <Card>
          <CardContent className="p-4">
            <div className="space-y-2">
              <h4 className="font-medium text-sm text-gray-700">
                Attached Files ({attachedFiles.length}/{maxFiles})
              </h4>
              <div className="space-y-2">
                {attachedFiles.map((file) => {
                  const FileIcon = getFileIcon(file.mimeType);
                  return (
                    <div
                      key={file.id}
                      className="flex items-center justify-between p-3 bg-gray-50 rounded-lg"
                    >
                      <div className="flex items-center space-x-3 flex-1 min-w-0">
                        <FileIcon className="h-5 w-5 text-gray-500 flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {file.originalName}
                          </p>
                          <p className="text-xs text-gray-500">
                            {formatFileSize(file.size)}
                            {file.uploadedAt && (
                              <span className="ml-2">
                                • {new Date(file.uploadedAt).toLocaleDateString()}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center space-x-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDownloadFile(file)}
                          className="h-8 w-8 p-0"
                        >
                          <Download className="h-4 w-4" />
                        </Button>
                        {!disabled && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveFile(file.id)}
                            className="h-8 w-8 p-0 text-red-500 hover:text-red-700"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {uploading && (
        <div className="flex items-center justify-center space-x-2 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Uploading files...</span>
        </div>
      )}
    </div>
  );
};

export default FileUpload;
