import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Headers } from '@nestjs/common';
import { RequestsService } from './requests.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { AuthorizationService } from '../authorization/authorization.service';

@Controller('requests')
export class RequestsController {

    constructor(private readonly requestService: RequestsService,
        private readonly authorizationService: AuthorizationService
    ) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    createRequest(@Body() dto: CreateRequestDto,
                @Headers('x-api-key') apiKey: string) {
        this.authorizationService.authorize(apiKey, dto.service, dto.operation);
        return this.requestService.createRequest(dto);
    }

    @Get(':requestId')
    getRequestById(@Param('requestId') requestId: string) {
        return this.requestService.getRequestById(requestId);
    }

    @Get(':requestId/result')
    async getRequestResult(@Param('requestId') requestId: string) {
        const request = await this.requestService.getRequestResult(requestId);
        return request.result;
    }
}
