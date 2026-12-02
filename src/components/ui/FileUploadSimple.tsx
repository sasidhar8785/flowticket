import React, { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FileText, Upload } from 'lucide-react';
import { DEFAULT_UPLOAD_POLICY, acceptAttribute, supportedText } from '@/lib/upload-policy';

interface AttachedFile {
  id: string;
  filename: string;
  originalName: string;
  size: number;
  mimeType: string;
  url: string;
  uploadedAt?: string;
}

interface FileUploadSimpleProps {
  attachedFiles?: AttachedFile[];
  onFilesChange?: (files: AttachedFile[]) => void;
  maxFileSize?: number;
  maxFiles?: number;
  className?: string;
}

const FileUploadSimple: React.FC<FileUploadSimpleProps> = ({
  attachedFiles = [],
  onFilesChange,
  maxFileSize = DEFAULT_UPLOAD_POLICY.maxFileBytes / (1024 * 1024),
  maxFiles = DEFAULT_UPLOAD_POLICY.maxFiles,
  className
}) => {
  const [isDragActive, setIsDragActive] = useState(false);

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    console.log('File selected:', event.target.files);
  };

  return (
    <div className={className}>
      <Card>
        <CardContent className="p-6">
          <div 
            className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors border-gray-300 hover:border-primary hover:bg-gray-50"
          >
            <Upload className="mx-auto h-12 w-12 text-gray-400 mb-4" />
            <div className="space-y-2">
              <p className="text-lg font-medium">
                Drop files here or click to upload
              </p>
              <p className="text-sm text-gray-500">
                {supportedText({ ...DEFAULT_UPLOAD_POLICY, maxFiles, maxFileBytes: maxFileSize * 1024 * 1024 })}
              </p>
            </div>
            <input
              type="file"
              multiple
              onChange={handleFileSelect}
              className="mt-4"
              accept={acceptAttribute()}
            />
          </div>
        </CardContent>
      </Card>
      
      {/* Show attached files count */}
      {attachedFiles.length > 0 && (
        <div className="mt-4 p-3 bg-gray-50 rounded-lg">
          <p className="text-sm text-gray-600">
            {attachedFiles.length} file(s) attached
          </p>
        </div>
      )}
    </div>
  );
};

export default FileUploadSimple;
